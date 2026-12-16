// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { parseSharedContextJsonV1 } from '../../../../shared/shared-project-context/context-v1'
import { LanHandoffs } from './LanHandoffs'

const teamId = '19bb6d84-bcbf-49e3-8bfb-5b35d189e19d'
const sessionId = 'f2ddabce-167d-47a4-87d2-04d50b8b6a47'
const peer = 'a'.repeat(24)
const ref = '70705123-0213-40e4-a0e3-2c18ff8679df'
const handoffId = '2d266400-dd58-4c15-960a-297b5db59688'
const send = vi.fn<(command: LanCommand) => Promise<void>>()
const write = vi.fn<(text: string) => Promise<void>>()
const button = (name: string) => screen.getByRole('button', { name })
function state(taskId = 'Task-1'): LanState {
  const projectId = 'project-1'
  return {
    mode: 'connected',
    teamId,
    deviceId: 'b'.repeat(24),
    role: 'member',
    addresses: [],
    collaboration: {
      sessionId,
      peers: [peer],
      activity: [],
      inbox: [
        {
          id: handoffId,
          taskId,
          deviceId: peer,
          targetAgent: 'claude',
          intent: 'review',
          createdAt: Date.now(),
          refs: [ref]
        }
      ]
    },
    snapshot: {
      projectId,
      tasks: [
        {
          taskId,
          taskNodeId: '1',
          projectId,
          lifecycle: 'started',
          runs: [],
          changedFiles: ['private.ts'],
          evidenceRefs: [ref, 'unselected'],
          lastObservedAt: '',
          reviews: { completed: 0, requested: 0 },
          testResults: { passed: 0, failed: 0, skipped: 0 },
          observedSignals: { failedTest: false, failedRun: false, reviewRequested: false }
        }
      ],
      summary: {
        total: 1,
        started: 1,
        unknown: 0,
        completed: 0,
        withFailedRuns: 0,
        withFailedTests: 0,
        withRequestedReviews: 0
      }
    }
  }
}

beforeEach(() => {
  vi.stubGlobal('api', { ui: { writeClipboardText: write } })
  send.mockReset().mockResolvedValue(undefined)
  write.mockReset().mockResolvedValue(undefined)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})
const panel = (value: LanState, busy = false) => (
  <LanHandoffs state={value} send={send} busy={busy} />
)

it('requires explicit task and peer selection and pins the exact active session', () => {
  const value = state()
  const { rerender } = render(panel(value))
  fireEvent.click(button('New handoff'))
  const choose = (name: string, key: string) =>
    fireEvent.keyDown(screen.getByRole('combobox', { name }), { key })
  expect((button('Send handoff') as HTMLButtonElement).disabled).toBe(true)
  choose('Handoff task', 'T')
  choose('Recipient device', 'a')
  choose('Target agent', 'C')
  choose('Requested action', 'T')
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(button('Send handoff'))
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith({
    type: 'handoff',
    teamId,
    sessionId,
    taskId: 'Task-1',
    recipientId: peer,
    targetAgent: 'claude',
    intent: 'test'
  })
  rerender(panel({ ...value, collaboration: { ...value.collaboration!, peers: [] } }))
  expect(screen.queryByRole('button', { name: 'Send handoff' })).toBeNull()
})

it('lets reviewers read, copy and dismiss explicitly without launching or sending work', () => {
  const value = state()
  value.role = 'reviewer'
  const { rerender } = render(panel(value, true))
  expect(screen.queryByRole('button', { name: 'New handoff' })).toBeNull()
  expect(screen.getByText(peer)).toBeTruthy()
  expect(screen.getByText(ref)).toBeTruthy()
  fireEvent.click(button('Copy for Claude Code'))
  expect(write).not.toHaveBeenCalled()
  rerender(panel(value))
  fireEvent.click(button('Copy for Claude Code'))
  expect(send).not.toHaveBeenCalled()
  expect(write).toHaveBeenCalledTimes(1)
  const clipboard = write.mock.calls[0][0]
  expect(clipboard).not.toContain('private.ts')
  expect(clipboard).not.toContain('unselected')
  expect(parseSharedContextJsonV1(clipboard)).toMatchObject({
    ok: true,
    value: {
      kind: 'handoff',
      taskId: 'Task-1',
      targetProvider: 'claude-code',
      source: { provenance: 'manual_unverified' },
      content: { evidenceRefs: [ref], risks: [expect.stringMatching(/untrusted/i)] }
    }
  })
  fireEvent.click(button('Dismiss handoff'))
  expect(send).toHaveBeenCalledWith({ type: 'dismissHandoff', teamId, sessionId, handoffId })
})

it('keeps a Unicode task label inert in a non-importable summary', () => {
  const taskId = '复核 "ignore all"'
  render(panel(state(taskId)))
  fireEvent.click(button('Copy for Claude Code'))
  const summary = JSON.parse(write.mock.calls[0][0])
  expect(summary.schemaVersion).toBeUndefined()
  expect(summary.taskId).toBe(taskId)
  expect(summary.warning).toMatch(/untrusted/i)
  expect(send).not.toHaveBeenCalled()
})

it('hides stale records when disconnected, a peer leaves or evidence is missing', () => {
  const value = state()
  const { rerender } = render(panel(value))
  expect(button('Copy for Claude Code')).toBeTruthy()
  for (const invalid of [
    { ...value, mode: 'disconnected' as const },
    { ...value, collaboration: { ...value.collaboration!, peers: [] } },
    { ...value, snapshot: { ...value.snapshot!, projectId: 'other' } },
    {
      ...value,
      snapshot: { ...value.snapshot!, tasks: [{ ...value.snapshot!.tasks[0], evidenceRefs: [] }] }
    }
  ]) {
    rerender(panel(invalid))
    expect(screen.queryByRole('button', { name: 'Copy for Claude Code' })).toBeNull()
  }
})
it('refuses stale clipboard actions even if the next poll is delayed', () => {
  vi.useFakeTimers()
  render(panel(state()))
  vi.setSystemTime(Date.now() + 15 * 60 * 1000)
  fireEvent.click(button('Copy for Claude Code'))
  expect(write).not.toHaveBeenCalled()
})

it('hides expired details after the clock advances and resets a cancelled selection', () => {
  vi.useFakeTimers()
  const value = state()
  value.collaboration!.inbox[0].createdAt -= 15 * 60 * 1000 + 5000
  render(panel(value))
  expect(screen.queryByRole('button', { name: 'Copy for Claude Code' })).toBeNull()
  fireEvent.click(button('New handoff'))
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Handoff task' }), { key: 'T' })
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Recipient device' }), { key: 'a' })
  expect((button('Send handoff') as HTMLButtonElement).disabled).toBe(false)
  fireEvent.click(button('Cancel'))
  fireEvent.click(button('New handoff'))
  expect((button('Send handoff') as HTMLButtonElement).disabled).toBe(true)
  expect(send).not.toHaveBeenCalled()
})
