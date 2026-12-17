// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanState, LanCommand } from '../../../../shared/lan-team'
import { LanDependencies } from './LanDependencies'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ i18n: locale })
}))

const projectId = 'project'
const teamId = crypto.randomUUID()
const sessionId = crypto.randomUUID()
const deviceId = 'a'.repeat(24)
const link = { taskId: 'Client', dependsOn: 'API' }
const send = vi.fn<(c: LanCommand) => Promise<void>>().mockResolvedValue(undefined)
function host(): LanState {
  return {
    mode: 'hosting',
    role: 'host',
    teamId,
    deviceId,
    addresses: [],
    collaboration: {
      sessionId,
      activity: [],
      peers: [],
      inbox: [],
      dependencies: { revision: 3, links: [link] }
    },
    snapshot: {
      projectId,
      tasks: ['API', 'Client', 'Docs'].map((taskId) => ({
        projectId,
        taskId,
        lifecycle: 'started'
      }))
    } as LanState['snapshot'],
    dependencyHistory: {
      projectId,
      hasMore: false,
      entries: [{ ...link, action: 'link', revision: 3, recordedAt: 1, operatorId: deviceId }]
    }
  }
}
const panel = (state: LanState, busy = false) => (
  <LanDependencies state={state} busy={busy} send={send} />
)
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const choose = (name: string, key: string) =>
  fireEvent.keyDown(screen.getByRole('combobox', { name }), { key })
afterEach(() => {
  cleanup()
  send.mockClear()
  locale.language = 'en'
})

it('requires distinct explicit selections and pins both host actions to the current revision', () => {
  const state = host()
  const { rerender } = render(panel(state))
  fireEvent.click(button('New dependency'))
  expect(button('Link tasks').disabled).toBe(true)
  choose('Dependent task', 'D')
  choose('Prerequisite task', 'A')
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(button('Link tasks'))
  expect(send).toHaveBeenCalledWith({
    type: 'setDependency',
    teamId,
    sessionId,
    revision: 3,
    action: 'link',
    taskId: 'Docs',
    dependsOn: 'API'
  })
  rerender(panel(state, true))
  expect(button('Remove dependency').disabled).toBe(true)
  rerender(panel(state))
  fireEvent.click(button('Remove dependency'))
  expect(send).toHaveBeenLastCalledWith({
    type: 'setDependency',
    teamId,
    sessionId,
    revision: 3,
    action: 'unlink',
    ...link
  })
})
it('rejects duplicate and cyclic links using the same rules as the shared graph', () => {
  render(panel(host()))
  fireEvent.click(button('New dependency'))
  choose('Dependent task', 'C')
  choose('Prerequisite task', 'A')
  expect(button('Link tasks').disabled).toBe(true)
  choose('Dependent task', 'A')
  choose('Prerequisite task', 'C')
  expect(button('Link tasks').disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
})
it.each(['session', 'revision', 'team', 'project'])(
  'discards old drafts when %s changes',
  (scope) => {
    const state = host()
    const { rerender } = render(panel(state))
    fireEvent.click(button('New dependency'))
    choose('Dependent task', 'D')
    choose('Prerequisite task', 'C')
    expect(button('Link tasks').disabled).toBe(false)
    const next = host()
    if (scope === 'session') {
      next.collaboration!.sessionId = crypto.randomUUID()
    }
    if (scope === 'revision') {
      next.collaboration!.dependencies!.revision++
    }
    if (scope === 'team') {
      next.teamId = crypto.randomUUID()
    }
    if (scope === 'project') {
      next.snapshot!.projectId = 'second'
      for (const task of next.snapshot!.tasks) {
        task.projectId = 'second'
      }
    }
    rerender(panel(next))
    expect(screen.queryByRole('button', { name: 'Link tasks' })).toBeNull()
    fireEvent.click(button('New dependency'))
    expect(button('Link tasks').disabled).toBe(true)
  }
)
it.each(['member', 'reviewer', 'tech-lead'] as const)(
  'shows only reported status to %s, never controls or private history',
  (role) => {
    const state: LanState = { ...host(), mode: 'connected', role }
    const { rerender } = render(panel(state))
    expect(screen.getByText('Prerequisite pending')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText('Dependency history')).toBeNull()
    state.snapshot!.tasks[0].lifecycle = 'unknown'
    rerender(panel(state))
    expect(screen.getByText('Prerequisite status unknown')).toBeTruthy()
    state.snapshot!.tasks[0].lifecycle = 'completed'
    rerender(panel(state))
    expect(screen.getByText('Prerequisite completed')).toBeTruthy()
    expect(send).not.toHaveBeenCalled()
  }
)
it('hides stale dependency data on old clients, disconnect, cross-project tasks or foreign history', () => {
  const state = host()
  const { rerender, container } = render(panel(state))
  expect(screen.getByText('Dependency history')).toBeTruthy()
  state.dependencyHistory!.projectId = 'other'
  state.snapshot!.tasks[0].projectId = 'other'
  rerender(panel(state))
  expect(screen.queryByText('Dependency history')).toBeNull()
  expect(container.textContent).not.toContain('API')
  rerender(panel({ ...host(), mode: 'reconnecting' }))
  expect(container.textContent).toBe('')
  rerender(panel({ ...host(), error: 'denied' }))
  expect(container.textContent).toBe('')
  const legacy = host()
  delete legacy.collaboration!.dependencies
  rerender(panel(legacy))
  expect(container.textContent).toBe('')
})
it('keeps the host history after unlinking and supports Chinese labels', () => {
  locale.language = 'zh'
  const state = host()
  state.dependencyHistory!.entries[0].action = 'unlink'
  state.collaboration!.dependencies!.links = []
  render(panel(state))
  fireEvent.click(screen.getByText('依赖变更记录'))
  expect(screen.getByText('已解除依赖')).toBeTruthy()
  expect(screen.getByText(deviceId)).toBeTruthy()
  expect(button('新建依赖')).toBeTruthy()
})

it('does not offer another link at capacity and bounds the host history', () => {
  const state = host()
  const deps = state.collaboration!.dependencies!
  deps.links = Array.from({ length: 64 }, (_, i) => ({ taskId: `T${i}`, dependsOn: 'API' }))
  deps.revision = 64
  state.snapshot!.tasks.push(
    ...deps.links.map(({ taskId }) => ({ ...state.snapshot!.tasks[0], taskId }))
  )
  const history = state.dependencyHistory!
  history.entries = Array.from({ length: 22 }, (_, i) => ({
    ...history.entries[0],
    revision: 64 - i
  }))
  history.hasMore = true
  render(panel(state))
  expect(screen.queryByRole('button', { name: 'New dependency' })).toBeNull()
  expect(screen.getByText(/All 64 links/)).toBeTruthy()
  expect(screen.getAllByText('Dependency added')).toHaveLength(20)
  expect(screen.getByText(/latest 20 changes/)).toBeTruthy()
})
