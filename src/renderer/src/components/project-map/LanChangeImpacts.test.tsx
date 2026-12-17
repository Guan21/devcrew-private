// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import type { LanCollaboration, LanImpactWarning } from '../../../../shared/lan-collaboration'
import { LanOverlapReview } from './LanOverlapReview'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ i18n: locale })
}))

const teamId = crypto.randomUUID()
const sessionId = crypto.randomUUID()
const projectId = 'app'
const deviceId = 'a'.repeat(24)
const ownerId = 'b'.repeat(24)
const path = 'api/login.ts'
const sourceTaskId = 'Authentication'
const taskId = 'Checkout'
const warning: LanImpactWarning = {
  sourceTaskId,
  taskId,
  ownerId,
  path,
  kind: 'api',
  basis: 'dependency',
  id: crypto.randomUUID(),
  revision: 0,
  status: 'open'
}
const share = {
  deviceId,
  taskId: sourceTaskId,
  agent: 'manual' as const,
  phase: 'working' as const,
  paths: [path]
}
const live: LanCollaboration = {
  sessionId,
  activity: [share],
  peers: [ownerId],
  inbox: [],
  overlaps: [],
  ownership: { revision: 1, assignments: [{ taskId, deviceId: ownerId, revision: 1 }] },
  dependencies: { revision: 1, links: [{ taskId, dependsOn: sourceTaskId }] },
  impacts: [warning]
}
const host: LanState = {
  mode: 'hosting',
  role: 'host',
  addresses: [],
  deviceId,
  teamId,
  collaboration: live,
  snapshot: {
    projectId,
    tasks: [
      { projectId, taskId },
      { projectId, taskId: sourceTaskId }
    ]
  } as LanState['snapshot']
}
const owner: LanState = { ...host, mode: 'connected', role: 'member', deviceId: ownerId }
const send = vi.fn<(_: LanCommand) => Promise<void>>().mockResolvedValue(undefined)
const panel = (state: LanState, busy = false) => (
  <LanOverlapReview state={state} busy={busy} send={send} />
)
afterEach(() => {
  cleanup()
  send.mockClear()
  locale.language = 'en'
})

it('shows the shared prerequisite and affected task only to its owner or the host', () => {
  const { rerender } = render(panel(owner))
  const notice = screen.getByRole('group', { name: path })
  for (const value of [taskId, sourceTaskId, ownerId, 'API', 'depends on']) {
    expect(notice.textContent).toContain(value)
  }
  expect(screen.queryByRole('button')).toBeNull()
  for (const state of [
    { ...owner, deviceId },
    { ...owner, role: 'reviewer' },
    { ...owner, mode: 'reconnecting' },
    { ...owner, error: 'denied' },
    { ...owner, mode: 'connected', role: 'host' }
  ] satisfies LanState[]) {
    rerender(panel(state))
    expect(screen.queryByRole('group')).toBeNull()
  }
  rerender(panel(host))
  expect(screen.getByRole('group', { name: path })).toBeTruthy()
})

it('drops stale notices when evidence, ownership, scope or protocol changes', () => {
  const { rerender } = render(panel(host))
  expect(screen.getByRole('group')).toBeTruthy()
  for (const change of [
    { impacts: undefined },
    { ownership: undefined },
    { dependencies: undefined },
    { ownership: { revision: 2, assignments: [{ deviceId, taskId, revision: 2 }] } },
    { activity: [{ ...share, paths: ['api/other.ts'] }] },
    { impacts: [{ ...warning, kind: 'schema' }] },
    { impacts: [{ ...warning, basis: 'directory' }] },
    { impacts: [{ ...warning, ownerId: deviceId }] }
  ] satisfies Partial<LanCollaboration>[]) {
    rerender(panel({ ...host, collaboration: { ...live, ...change } }))
    expect(screen.queryByRole('group')).toBeNull()
  }
  rerender(panel({ ...host, snapshot: { ...host.snapshot!, projectId: 'other' } }))
  expect(screen.queryByRole('group')).toBeNull()
})

it('binds actions to the host warning, revision, session and path', () => {
  const { rerender, container } = render(panel(host, true))
  expect((screen.getByRole('button', { name: 'Acknowledge' }) as HTMLButtonElement).disabled).toBe(
    true
  )
  rerender(panel(host))
  const command = {
    type: 'decideOverlap',
    teamId,
    sessionId,
    path,
    warningId: warning.id,
    revision: 0
  }
  fireEvent.click(screen.getByRole('button', { name: 'Acknowledge' }))
  expect(send).toHaveBeenLastCalledWith({ ...command, decision: 'acknowledged' })
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss as false positive' }))
  expect(send).toHaveBeenLastCalledWith({ ...command, decision: 'dismissed' })
  rerender(
    panel({
      ...host,
      collaboration: {
        ...live,
        impacts: [
          {
            ...warning,
            status: 'dismissed',
            revision: 1,
            operatorId: deviceId,
            recordedAt: Date.now()
          }
        ]
      }
    })
  )
  const reviewed = container.querySelector('details[data-reviewed-impacts]') as HTMLDetailsElement
  expect(reviewed.open).toBe(false)
  reviewed.open = true
  fireEvent.click(screen.getByRole('button', { name: 'Reopen' }))
  expect(send).toHaveBeenLastCalledWith({ ...command, decision: 'reopened', revision: 1 })
})

it('explains shared directories independently of explicit dependencies in Chinese', () => {
  locale.language = 'zh'
  const directory: LanCollaboration = {
    ...live,
    dependencies: { revision: 2, links: [] },
    activity: [share, { ...share, taskId, deviceId: ownerId, paths: ['api/checkout.ts'] }],
    impacts: [{ ...warning, kind: 'module', basis: 'directory' }]
  }
  const { rerender } = render(panel({ ...owner, collaboration: directory }))
  expect(screen.getByText('任务可能受影响')).toBeTruthy()
  expect(screen.getByRole('group').textContent).toContain('同一目录')
  rerender(panel({ ...owner, collaboration: { ...directory, activity: [share] } }))
  expect(screen.queryByRole('group')).toBeNull()
})
