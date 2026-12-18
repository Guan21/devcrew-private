// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanReport } from '../../../../shared/lan-collaboration'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { TEAM_EVENT_TYPES } from '../../../../shared/team-development-event'
import { LanTeamReports } from './LanTeamReports'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useTranslation: () => ({ i18n: locale })
}))

const teamId = crypto.randomUUID()
const sessionId = crypto.randomUUID()
const projectId = 'app'
const deviceId = 'a'.repeat(24)
const taskId = 'Billing'
const report: LanReport = {
  deviceId,
  taskId,
  eventId: crypto.randomUUID(),
  eventType: 'TEST_RESULT',
  producer: 'ci',
  observedAt: '2026-12-17T12:20:00Z'
}
const live = { sessionId, activity: [], peers: [], inbox: [], reports: [report] }
const member: LanState = {
  mode: 'connected',
  role: 'member',
  teamId,
  deviceId,
  addresses: [],
  snapshot: {
    projectId,
    tasks: [
      { taskId, projectId },
      { taskId: 'Elsewhere', projectId: 'other' }
    ]
  } as LanState['snapshot'],
  collaboration: live
}
const send = vi
  .fn<(command: LanCommand, projectId: string) => Promise<void>>()
  .mockResolvedValue(undefined)
const panel = (state: LanState, busy = false) => (
  <LanTeamReports state={state} send={send} busy={busy} />
)
const choose = (name: string, key: string) =>
  fireEvent.keyDown(screen.getByRole('combobox', { name }), { key })
const submit = () => screen.getByRole('button', { name: 'Submit report' }) as HTMLButtonElement
afterEach(() => {
  cleanup()
  send.mockClear()
  locale.language = 'en'
})

it('keeps reports collapsed, limits history to 48 and filters other project tasks', () => {
  const reports = Array.from({ length: 50 }, (_, i) => ({
    ...report,
    eventId: crypto.randomUUID(),
    eventType: TEAM_EVENT_TYPES[i % 17]
  }))
  const foreign = { ...report, taskId: 'Elsewhere' }
  const { container } = render(
    panel({ ...member, collaboration: { ...live, reports: [foreign, ...reports] } })
  )
  const details = container.querySelector('details')!
  expect(details.open).toBe(false)
  details.open = true
  expect(screen.getByText('Task reports (48)')).toBeTruthy()
  expect(screen.getAllByRole('listitem')).toHaveLength(48)
  expect(screen.queryByText('Elsewhere')).toBeNull()
  expect(screen.queryByText(reports[48].eventId)).toBeNull()
  const first = screen.getAllByRole('listitem')[0]
  expect(first.textContent).toContain(reports[0].eventId)
  expect(first.textContent).toContain(deviceId)
  expect(first.textContent).toContain('Task started · CI')
  expect(first.querySelector('time')?.dateTime).toBe(new Date(report.observedAt).toISOString())
  expect(send).not.toHaveBeenCalled()
})

it('rejects an out-of-project task and limits reviewers to review findings', () => {
  const { container, rerender } = render(panel(member))
  container.querySelector('details')!.open = true
  choose('Task to report', 'E')
  choose('Report type', 'F')
  expect(submit().disabled).toBe(true)
  rerender(panel({ ...member, role: 'reviewer' }))
  expect(screen.getByRole('combobox', { name: 'Report type' }).textContent).not.toContain(
    'Files changed'
  )
})

it('requires a scoped task and event selection and disables submission while busy', () => {
  const { rerender, container } = render(panel(member))
  container.querySelector('details')!.open = true
  choose('Report type', 'F')
  expect(submit().disabled).toBe(true)
  choose('Task to report', 'B')
  choose('Reported source', 'C')
  expect(submit().disabled).toBe(false)
  rerender(panel(member, true))
  expect(submit().disabled).toBe(true)
  rerender(panel(member))
  fireEvent.click(submit())
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith(
    {
      type: 'report',
      teamId,
      sessionId,
      taskId,
      producer: 'codex',
      eventType: 'FILES_CHANGED',
      eventId: expect.stringMatching(/^[\da-f-]{36}$/),
      observedAt: expect.stringMatching(/Z$/)
    },
    projectId
  )
  expect(submit().disabled).toBe(true)
})

it('offers only review findings to reviewers and hides stale drafts after task removal', () => {
  const state = { ...member, role: 'reviewer' as const }
  const { container, rerender } = render(panel(state))
  container.querySelector('details')!.open = true
  choose('Task to report', 'B')
  choose('Report type', 'R')
  fireEvent.click(submit())
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ eventType: 'REVIEW_FINDING_CREATED', producer: 'human' }),
    projectId
  )
  rerender(panel({ ...state, snapshot: { ...member.snapshot!, tasks: [] } }))
  expect(screen.queryByText(report.eventId)).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

it('supports Chinese labels for hosts and hides reports after disconnect or downgrade', () => {
  locale.language = 'zh'
  const { container, rerender } = render(panel({ ...member, mode: 'hosting', role: 'host' }))
  container.querySelector('details')!.open = true
  expect(screen.getByText('任务上报记录 (1)')).toBeTruthy()
  expect(screen.getByText('测试结果 · CI')).toBeTruthy()
  for (const state of [
    { ...member, collaboration: { ...live, reports: undefined } },
    { ...member, mode: 'reconnecting' },
    { ...member, error: 'denied' },
    { ...member, snapshot: undefined },
    { ...member, role: 'host' }
  ] satisfies LanState[]) {
    rerender(panel(state))
    expect(container.textContent).toBe('')
  }
})
