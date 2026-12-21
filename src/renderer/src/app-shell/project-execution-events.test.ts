import { expect, it } from 'vitest'
import type { HarnessMapSnapshot } from '../components/harness/map-snapshots'
import { harnessActivity, attemptActivity } from './project-execution-events'

const observed = {
  source: 'desktop_snapshot',
  worktree: 'identity:wt2:local:a',
  run: 'r',
  phase: 'running',
  agentEvents: [],
  tasks: [{ taskId: '42', id: 'build', dispatchId: 'd', agent: 'codex' }],
  observations: [
    {
      taskId: '42',
      id: 'build',
      dispatchId: 'd',
      agent: 'codex',
      at: '2026-12-01T00:00:00Z',
      state: 'running'
    }
  ]
} as unknown as HarnessMapSnapshot

it('observes only real desktop task transitions on the selected identity', () => {
  const target = observed.worktree
  expect(harnessActivity('A', target, observed, false).map((e) => e.eventType)).toEqual([
    'task.started'
  ])
  expect(harnessActivity('B', 'other', observed, false)).toEqual([])
  expect(harnessActivity('A', target, { ...observed, source: 'imported_receipt' }, false)).toEqual(
    []
  )
  expect(
    harnessActivity(
      'A',
      target,
      { ...observed, observations: [{ ...observed.observations[0], state: 'unverifiable' }] },
      false
    )
  ).toEqual([])
})

it('does not infer task completion from a native provider attempt', () => {
  const row = {
    taskId: '42',
    runId: 'r',
    attemptId: 'one',
    receivedAt: 10,
    terminalState: 'failed' as const
  }
  const a = attemptActivity('A', 'workspace', [row])
  expect(a.map((e) => e.eventType)).toEqual(['agent.failed'])
  expect(a[0].eventId).not.toEqual(attemptActivity('B', 'workspace', [row])[0].eventId)
  expect(attemptActivity('A', 'workspace', [{ ...row, receivedAt: Number.NaN }])).toEqual([])
})
