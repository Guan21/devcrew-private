// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import type { LanOverlap, LanOverlapDecision } from '../../../../shared/lan-collaboration'
import { LanCollaboration } from './LanCollaboration'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ i18n: locale })
}))
vi.mock('../../store', () => ({ useAppStore: (read: (s: object) => unknown) => read({}) }))

const projectId = 'lab'
const teamId = crypto.randomUUID()
const sessionId = crypto.randomUUID()
const operatorId = 'a'.repeat(24)
const recordedAt = Date.parse('2026-12-16T21:00:00Z')
const participants = [
  { taskId: 'Queue API', deviceId: operatorId },
  { taskId: 'UI', deviceId: 'b'.repeat(24) }
]
const path = 'src/queue.ts'
const warning: LanOverlap = {
  id: crypto.randomUUID(),
  path,
  participants,
  revision: 1,
  status: 'open'
}
const entry: LanOverlapDecision = {
  sequence: 4,
  warningId: warning.id,
  operatorId,
  recordedAt,
  revision: 2,
  decision: 'acknowledged',
  taskIds: participants.map((t) => t.taskId)
}
const report = { projectId, entries: [entry], hasMore: false }
const live = {
  sessionId,
  activity: participants.map((p) => ({
    ...p,
    agent: 'manual' as const,
    phase: 'working' as const,
    paths: [path]
  })),
  peers: [participants[1].deviceId],
  inbox: [],
  overlaps: [warning]
}
const host: LanState = {
  mode: 'hosting',
  role: 'host',
  addresses: [],
  deviceId: operatorId,
  teamId,
  snapshot: {
    projectId,
    tasks: participants.map(({ taskId }) => ({ projectId, taskId }))
  } as LanState['snapshot'],
  collaboration: live
}
const send = vi.fn<(_: LanCommand) => Promise<void>>().mockResolvedValue(undefined)
const panel = (state: LanState, busy = false) => (
  <LanCollaboration state={state} send={send} busy={busy} />
)
const acknowledged: LanOverlap = {
  ...warning,
  revision: 2,
  status: 'acknowledged',
  operatorId,
  recordedAt
}
afterEach(() => {
  cleanup()
  send.mockClear()
  locale.language = 'en'
})

it('explains the live path with task and device evidence and binds each choice to the exact host revision', () => {
  const { rerender } = render(panel(host, true))
  const alert = screen.getByRole('alert')
  for (const p of participants) {
    expect(alert.textContent).toContain(p.taskId)
    expect(alert.textContent).toContain(p.deviceId)
  }
  expect(alert.textContent).toContain(path)
  expect(alert.textContent).toContain(warning.id)
  expect((screen.getByRole('button', { name: 'Acknowledge' }) as HTMLButtonElement).disabled).toBe(
    true
  )
  expect(send).not.toHaveBeenCalled()
  rerender(panel(host))
  for (const [label, decision] of [
    ['Acknowledge', 'acknowledged'],
    ['Dismiss as false positive', 'dismissed']
  ]) {
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(send).toHaveBeenLastCalledWith({
      type: 'decideOverlap',
      teamId,
      sessionId,
      warningId: warning.id,
      path,
      decision,
      revision: 1
    })
    expect(screen.getByRole('alert')).toBeTruthy()
  }
  expect(send).toHaveBeenCalledTimes(2)
})

it.each(['acknowledged', 'dismissed'] as const)(
  'allows the host to reopen a %s warning without blocking work',
  (status) => {
    const next = { ...acknowledged, status }
    const { container } = render(panel({ ...host, collaboration: { ...live, overlaps: [next] } }))
    expect(screen.queryByRole('alert')).toBeNull()
    const reviewed = container.querySelector(
      'details[data-reviewed-overlaps]'
    ) as HTMLDetailsElement
    expect(reviewed.open).toBe(false)
    reviewed.open = true
    expect(reviewed.textContent).toContain(operatorId)
    expect(reviewed.querySelector('time')?.dateTime).toBe(new Date(recordedAt).toISOString())
    fireEvent.click(within(reviewed).getByRole('button', { name: 'Reopen' }))
    expect(send).toHaveBeenCalledWith({
      type: 'decideOverlap',
      teamId,
      sessionId,
      warningId: next.id,
      path,
      decision: 'reopened',
      revision: 2
    })
  }
)

it('retains the local warning only when a legacy host has no negotiated decisions', () => {
  const { rerender } = render(panel({ ...host, collaboration: { ...live, overlaps: undefined } }))
  expect(screen.getByRole('alert').textContent).toContain(path)
  expect(screen.queryByRole('button')).toBeNull()
  rerender(panel({ ...host, collaboration: { ...live, overlaps: [] } }))
  expect(screen.queryByRole('alert')).toBeNull()
})

it.each(['member', 'reviewer', 'tech-lead', 'host'] as const)(
  'never offers host actions or private history while connected as %s',
  (role) => {
    const { container } = render(
      panel({ ...host, role, mode: 'connected', overlapHistory: report })
    )
    expect(screen.getByRole('alert').textContent).toContain(path)
    expect(container.querySelector('button, [data-overlap-history]')).toBeNull()
  }
)

it('retains only the scoped audit after sharing stops and keeps paths out of history', () => {
  const previous = {
    ...entry,
    sequence: 5,
    revision: 3,
    decision: 'reopened' as const,
    path: 'secret.ts'
  }
  const state = {
    ...host,
    collaboration: { ...live, activity: [], overlaps: [] },
    overlapHistory: { ...report, entries: [previous, entry], hasMore: true }
  }
  const { container, rerender } = render(panel(state))
  const history = container.querySelector('details[data-overlap-history]')!
  expect(history.textContent).toContain('Reopened')
  expect(history.textContent).toContain(entry.warningId)
  expect(history.textContent).toContain(entry.operatorId)
  expect(history.textContent).toContain(entry.taskIds[0])
  expect(history.textContent).not.toContain('secret.ts')
  expect(history.textContent).not.toContain(path)
  expect(history.querySelector('li')?.getAttribute('data-overlap-sequence')).toBe('5')
  expect(container.querySelector('button')).toBeNull()
  for (const patch of [
    { overlapHistory: { ...report, projectId: 'different' } },
    { mode: 'disconnected' },
    { role: 'reviewer' },
    { error: 'denied' }
  ] satisfies Partial<LanState>[]) {
    rerender(panel({ ...state, ...patch }))
    expect(container.querySelector('[data-overlap-history]')).toBeNull()
  }
})

it('removes stale participants from consideration and updates the localized controls after a new observation', () => {
  locale.language = 'zh'
  const { rerender } = render(
    panel({ ...host, collaboration: { ...live, activity: [live.activity[0]] } })
  )
  expect(screen.queryByRole('alert')).toBeNull()
  const row = { ...warning, id: crypto.randomUUID(), revision: 3 }
  rerender(panel({ ...host, collaboration: { ...live, overlaps: [row] } }))
  expect(screen.getByRole('alert').textContent).toContain('文件可能重叠')
  fireEvent.click(screen.getByRole('button', { name: '已知悉' }))
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ warningId: row.id, revision: 3 }))
})

it('uses the new revision after reopening, even when the same path stays live', () => {
  const { container, rerender } = render(panel(host))
  const update = (row: LanOverlap) =>
    rerender(panel({ ...host, collaboration: { ...live, overlaps: [row] } }))
  update(acknowledged)
  expect(screen.queryByRole('alert')).toBeNull()
  update({ ...warning, revision: 3 })
  expect(container.querySelector('[data-reviewed-overlaps]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Dismiss as false positive' }))
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 3, warningId: warning.id, decision: 'dismissed' })
  )
  update({ ...acknowledged, status: 'dismissed', revision: 4 })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(container.querySelector('[data-overlap-status="dismissed"]')).toBeTruthy()
})

it('shows at most twenty decisions and never renders stale paths from another task', () => {
  const entries = Array.from({ length: 21 }, (_, i) => ({
    ...entry,
    sequence: 21 - i,
    revision: 21 - i
  }))
  const { container } = render(
    panel({
      ...host,
      overlapHistory: { ...report, entries },
      collaboration: {
        ...live,
        overlaps: [
          {
            ...warning,
            participants: [participants[0], { ...participants[1], taskId: 'different' }]
          }
        ]
      }
    })
  )
  expect(screen.queryByRole('alert')).toBeNull()
  expect(container.querySelectorAll('[data-overlap-sequence]')).toHaveLength(20)
  expect(container.querySelector('[data-overlap-sequence="1"]')).toBeNull()
  expect(container.textContent).not.toContain('different')
})
