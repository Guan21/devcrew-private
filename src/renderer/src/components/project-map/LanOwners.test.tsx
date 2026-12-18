// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { MAX_LAN_ASSIGNMENTS } from '../../../../shared/lan-ownership'
import { LanOwners } from './LanOwners'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ i18n: locale })
}))
const main = 'a'.repeat(24),
  guest = 'b'.repeat(24),
  lead = 'c'.repeat(24)
const teamId = crypto.randomUUID(),
  sessionId = crypto.randomUUID(),
  projectId = 'alpha'
const send = vi.fn<(c: LanCommand) => Promise<void>>().mockResolvedValue(undefined)
const cmd = { type: 'setOwner', teamId, sessionId, revision: 3 }
function host(): LanState {
  return {
    teamId,
    deviceId: main,
    mode: 'hosting',
    role: 'host',
    addresses: [],
    members: [
      { id: guest, name: 'Laptop', role: 'member', online: false },
      { id: lead, name: 'Office', role: 'tech-lead', online: true, roleManaged: true },
      {
        id: 'd'.repeat(24),
        name: 'Blocked',
        role: 'member',
        online: false,
        projectRestricted: true
      },
      { id: 'e'.repeat(24), name: 'Reviewer', role: 'reviewer', online: true }
    ],
    snapshot: {
      projectId,
      tasks: ['Client', 'API', 'Docs'].map((taskId) => ({
        taskId,
        projectId,
        lifecycle: 'started'
      }))
    } as LanState['snapshot'],
    collaboration: {
      sessionId,
      peers: [],
      inbox: [],
      activity: [],
      ownership: {
        revision: 3,
        assignments: [
          { taskId: 'API', deviceId: guest, revision: 2 },
          { taskId: 'Docs', deviceId: main, revision: 3 }
        ]
      }
    },
    ownerHistory: {
      projectId,
      entries: [
        {
          taskId: 'Docs',
          revision: 3,
          operatorId: main,
          previousDeviceId: guest,
          deviceId: main,
          action: 'transfer',
          recordedAt: 1
        }
      ],
      hasMore: false
    }
  }
}
const panel = (state: LanState, busy = false) => <LanOwners state={state} busy={busy} send={send} />
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: string) => fireEvent.click(button(name))
const choose = (name: string, key: string) =>
  fireEvent.keyDown(screen.getByRole('combobox', { name }), { key })
afterEach(() => {
  cleanup()
  send.mockClear()
  locale.language = 'en'
})

it('assigns to an offline member and transfers to the host using current scope and revision', () => {
  const { rerender } = render(panel(host()))
  expect(screen.getByText('Ownership history')).toBeTruthy()
  click('Assign or transfer')
  choose('Task to assign', 'C')
  expect(button('Assign task').disabled).toBe(true)
  choose('Owner device', 'L')
  click('Assign task')
  expect(send).toHaveBeenCalledWith({ ...cmd, taskId: 'Client', deviceId: guest })
  click('Cancel')
  click('Assign or transfer')
  choose('Task to assign', 'A')
  expect(button('Transfer task').disabled).toBe(true)
  choose('Owner device', 'Y')
  rerender(panel(host(), true))
  expect(button('Transfer task').disabled).toBe(true)
  rerender(panel(host()))
  click('Transfer task')
  expect(send).toHaveBeenLastCalledWith({ ...cmd, taskId: 'API', deviceId: main })
  fireEvent.click(screen.getAllByRole('button', { name: 'Unassign' })[0])
  expect(send).toHaveBeenLastCalledWith({ ...cmd, taskId: 'API', deviceId: null })
})

it('rechecks eligibility when a previously selected device is restricted', () => {
  const state = host()
  const { rerender } = render(panel(state))
  click('Assign or transfer')
  choose('Task to assign', 'C')
  choose('Owner device', 'O')
  expect(button('Assign task').disabled).toBe(false)
  state.members![1].projectRestricted = true
  rerender(panel(state))
  expect(button('Assign task').disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
})

it.each(['member', 'tech-lead'] as const)('allows %s only self claim and own release', (role) => {
  const state: LanState = { ...host(), mode: 'connected', role, deviceId: guest }
  render(panel(state))
  expect(screen.queryByText('Ownership history')).toBeNull()
  expect(screen.queryByText('Assign or transfer')).toBeNull()
  expect(screen.getByText(`You · ${guest}`)).toBeTruthy()
  click('Claim a task')
  expect(screen.queryByRole('combobox', { name: 'Owner device' })).toBeNull()
  expect(button('Claim task').disabled).toBe(true)
  choose('Unassigned task', 'C')
  click('Claim task')
  expect(send).toHaveBeenCalledWith({ ...cmd, taskId: 'Client', deviceId: guest })
  click('Release task')
  expect(send).toHaveBeenLastCalledWith({ ...cmd, taskId: 'API', deviceId: null })
  expect(send).toHaveBeenCalledTimes(2)
})
it('keeps reviewers read-only even for a stale assignment', () => {
  render(panel({ ...host(), mode: 'connected', role: 'reviewer', deviceId: guest }))
  expect(screen.getByText('Task ownership')).toBeTruthy()
  expect(screen.queryByRole('button')).toBeNull()
  expect(screen.queryByText('Ownership history')).toBeNull()
})
it.each(['session', 'team', 'device', 'revision', 'project'])(
  'drops selection when %s changes',
  (key) => {
    const { rerender } = render(panel(host()))
    click('Assign or transfer')
    choose('Task to assign', 'C')
    choose('Owner device', 'L')
    const next = host()
    if (key === 'session') {
      next.collaboration!.sessionId = crypto.randomUUID()
    }
    if (key === 'team') {
      next.teamId = crypto.randomUUID()
    }
    if (key === 'device') {
      next.deviceId = '9'.repeat(24)
    }
    if (key === 'revision') {
      next.collaboration!.ownership!.revision++
    }
    if (key === 'project') {
      next.snapshot!.projectId = 'beta'
      for (const task of next.snapshot!.tasks) {
        task.projectId = 'beta'
      }
    }
    rerender(panel(next))
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(send).not.toHaveBeenCalled()
  }
)
it('hides foreign tasks and history, unsupported clients, lost connections and unavailable data', () => {
  const state = host()
  state.ownerHistory!.projectId = 'other'
  state.snapshot!.tasks[1].projectId = 'other'
  const { container, rerender } = render(panel(state))
  expect(screen.queryByText('Ownership history')).toBeNull()
  expect(container.textContent).not.toContain('API')
  const old = host()
  delete old.collaboration!.ownership
  for (const invalid of [
    old,
    { ...host(), mode: 'reconnecting' as const },
    { ...host(), error: 'denied' as const },
    { ...host(), deviceId: undefined }
  ]) {
    rerender(panel(invalid))
    expect(container.textContent).toBe('')
  }
})
it('keeps Chinese host audit after automatic retirement', () => {
  locale.language = 'zh'
  const state = host()
  state.collaboration!.ownership!.assignments = []
  state.ownerHistory!.entries[0] = {
    ...state.ownerHistory!.entries[0],
    action: 'retire',
    operatorId: null,
    deviceId: null
  }
  render(panel(state))
  expect(screen.getByText('负责人变更记录')).toBeTruthy()
  expect(screen.getByText('授权变更，已自动解除')).toBeTruthy()
  expect(screen.getByText(guest)).toBeTruthy()
})

it.each(['B', 'R'])('excludes restricted and reviewer devices from assignment (%s)', (key) => {
  render(panel(host()))
  click('Assign or transfer')
  choose('Task to assign', 'C')
  choose('Owner device', key)
  expect(button('Assign task').disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
})
it('excludes tasks already owned from claim choices', () => {
  render(panel({ ...host(), mode: 'connected', role: 'member', deviceId: main }))
  click('Claim a task')
  choose('Unassigned task', 'A')
  expect(button('Claim task').disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
})

it('allows transfers at capacity but never claims a new task past the limit', () => {
  const state = host()
  const assignments = Array.from({ length: MAX_LAN_ASSIGNMENTS }, (_, i) => ({
    taskId: `Task-${i}`,
    deviceId: guest,
    revision: i + 1
  }))
  state.collaboration!.ownership = { revision: MAX_LAN_ASSIGNMENTS, assignments }
  state.snapshot!.tasks.push(
    ...assignments.map(({ taskId }) => ({ ...state.snapshot!.tasks[0], taskId }))
  )
  const { rerender } = render(panel(state))
  expect(screen.getByText(/All 64 assignments/)).toBeTruthy()
  click('Assign or transfer')
  choose('Task to assign', 'T')
  choose('Owner device', 'Y')
  expect(button('Transfer task').disabled).toBe(false)
  rerender(panel({ ...state, role: 'member', mode: 'connected', deviceId: guest }))
  expect(screen.queryByText('Claim a task')).toBeNull()
  expect(screen.getAllByText('Release task')).toHaveLength(MAX_LAN_ASSIGNMENTS)
  expect(send).not.toHaveBeenCalled()
})
