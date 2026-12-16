import { afterEach, expect, it } from 'vitest'
import { rememberHarnessSnapshot, useHarnessSnapshots } from './map-snapshots'
import type { ExecutionReport } from '../../../../shared/harness/report'

function report(seq: number, agent: 'claude' | 'codex' = 'codex'): ExecutionReport {
  return {
    version: 1,
    source: 'desktop_snapshot',
    run: 'run_first',
    digest: 'a'.repeat(64),
    executionDigest: 'b'.repeat(64),
    worktree: 'identity:wt2:local:one',
    generatedAt: new Date(1700000000000 + seq * 1000).toISOString(),
    tasks: [
      {
        id: 'build',
        taskId: 'task_1',
        dispatchId: 'ctx_1',
        role: 'implement',
        agent,
        state: 'running'
      }
    ]
  } as ExecutionReport
}
afterEach(() => useHarnessSnapshots.setState([], true))
it.each(['codex', 'claude'] as const)(
  'keeps only observed %s state changes without replaying identical polls',
  (agent) => {
    const start = report(1, agent)
    rememberHarnessSnapshot(start)
    rememberHarnessSnapshot(report(2, agent))
    const done = report(3, agent)
    done.tasks[0].state = 'succeeded'
    rememberHarnessSnapshot(done)
    const events = useHarnessSnapshots.getState()[0].observations
    expect(events.map((e) => [e.agent, e.taskId, e.dispatchId, e.state, e.at])).toEqual([
      [agent, 'task_1', 'ctx_1', 'running', start.generatedAt],
      [agent, 'task_1', 'ctx_1', 'succeeded', done.generatedAt]
    ])
  }
)
it('separates runs, checkouts, plan revisions and execution digests and ignores imports', () => {
  rememberHarnessSnapshot(report(1))
  rememberHarnessSnapshot({ ...report(2), source: 'imported_receipt' })
  expect(useHarnessSnapshots.getState()[0].generatedAt).toBe(report(1).generatedAt)
  for (const change of [
    { run: 'run_next' },
    { digest: 'd'.repeat(64) },
    { executionDigest: 'f'.repeat(64) },
    { worktree: 'identity:wt2:local:two' }
  ]) {
    const latest = { ...report(3), ...change }
    rememberHarnessSnapshot(latest)
    expect(useHarnessSnapshots.getState()[0].observations.map((e) => e.at)).toEqual([
      latest.generatedAt
    ])
  }
  expect(useHarnessSnapshots.getState()).toHaveLength(2)
})
it('bounds noisy histories while preserving dispatch changes', () => {
  for (let i = 0; i < 65; i++) {
    const value = report(i)
    value.tasks[0].dispatchId = `ctx_${i}`
    rememberHarnessSnapshot(value)
  }
  expect(useHarnessSnapshots.getState()[0].observations).toHaveLength(48)
  expect(useHarnessSnapshots.getState()[0].observations.at(-1)?.dispatchId).toBe('ctx_64')
})
