import { parseDevelopmentEventReplay } from '../../../../shared/development-event-schema'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../../../../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../../../../shared/activity-graph/development-event-to-activity-graph'
import { projectActivityGraphState } from '../../../../shared/project-state/project-state'
import { afterEach, expect, it } from 'vitest'
import { rememberHarnessSnapshot, useHarnessSnapshots } from './map-snapshots'
import { buildHarness } from '../../../../shared/harness/builder'
import { reportFromView, type ExecutionReport } from '../../../../shared/harness/report'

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
  expect(useHarnessSnapshots.getState()[0].agentEvents).toHaveLength(48)
  expect(useHarnessSnapshots.getState()[0].observations.at(-1)?.dispatchId).toBe('ctx_64')
})

it.each(['claude', 'codex'] as const)(
  'replays observed %s dispatches once across gaps without finishing the task',
  (agent) => {
    const first = report(1, agent)
    rememberHarnessSnapshot(first)
    const gap = report(2, agent)
    gap.tasks[0].state = 'unverifiable'
    rememberHarnessSnapshot(gap)
    rememberHarnessSnapshot(report(3, agent))
    const done = report(4, agent)
    done.tasks[0].state = 'succeeded'
    rememberHarnessSnapshot(done)
    rememberHarnessSnapshot(report(5, agent))
    rememberHarnessSnapshot({ ...done, generatedAt: report(6).generatedAt })
    const { agentEvents } = useHarnessSnapshots.getState()[0]
    expect(agentEvents).toMatchObject([
      {
        version: 1,
        source: 'desktop-harness',
        eventType: 'agent.started',
        actor: { type: 'agent', provider: agent },
        taskId: 'task_1',
        sessionId: 'ctx_1',
        occurredAt: first.generatedAt
      },
      { eventType: 'agent.completed', occurredAt: done.generatedAt }
    ])
    const replay = parseDevelopmentEventReplay(JSON.parse(JSON.stringify(agentEvents)))
    if (!replay.ok) {
      throw new Error(replay.error)
    }
    expect(replay.events).toEqual(agentEvents)
    const projectId = agentEvents[0].projectId
    const graph = [...replay.events, ...replay.events].reduce(
      (g, e) => applyActivityGraphUpdate(g, projectDevelopmentEventToGraphUpdates(e)!),
      createActivityGraph()
    )
    const result = projectActivityGraphState(graph, projectId)
    expect(result.tasks).toMatchObject([
      {
        taskId: 'task_1',
        lifecycle: 'unknown',
        runs: [{ runId: 'ctx_1', status: 'completed' }],
        testResults: { passed: 0, failed: 0, skipped: 0 },
        changedFiles: []
      }
    ])
    expect(result.tasks[0].evidenceRefs).toHaveLength(2)
  }
)
it('does not fabricate starts, failures, or cross-scope evidence', () => {
  for (const state of ['queued', 'starting', 'unverifiable'] as const) {
    const r = report(1)
    r.tasks[0].state = state
    rememberHarnessSnapshot(r)
  }
  const missing = report(2)
  delete missing.tasks[0].dispatchId
  rememberHarnessSnapshot(missing)
  expect(useHarnessSnapshots.getState()[0].agentEvents).toEqual([])
  const done = report(3)
  done.tasks[0].state = 'succeeded'
  rememberHarnessSnapshot(done)
  rememberHarnessSnapshot(report(4))
  const events = useHarnessSnapshots.getState()[0].agentEvents
  expect(events.map((e) => e.eventType)).toEqual(['agent.completed'])
  rememberHarnessSnapshot({ ...report(5), source: 'rechecked_checkpoint' })
  expect(useHarnessSnapshots.getState()[0].agentEvents).toEqual(events)
  rememberHarnessSnapshot({ ...done, executionDigest: 'f'.repeat(64) })
  const next = useHarnessSnapshots.getState()[0].agentEvents
  expect(next).toHaveLength(1)
  expect(next[0].eventId).not.toBe(events[0].eventId)
  expect(next[0].projectId).not.toBe(events[0].projectId)
})

it('rejects a dispatch reassigned to a different task or provider and resolves equal-time observations', () => {
  rememberHarnessSnapshot(report(1))
  const done = report(1)
  done.tasks[0].state = 'succeeded'
  const send = (task: ExecutionReport['tasks'][number]) =>
    rememberHarnessSnapshot({ ...done, tasks: [task] })
  send({ ...done.tasks[0], taskId: 'task_other' })
  send({ ...done.tasks[0], agent: 'claude' })
  expect(useHarnessSnapshots.getState()[0].agentEvents).toHaveLength(1)
  rememberHarnessSnapshot(done)
  const { agentEvents } = useHarnessSnapshots.getState()[0]
  expect(agentEvents).toHaveLength(2)
  const graph = agentEvents
    .toReversed()
    .reduce(
      (g, e) => applyActivityGraphUpdate(g, projectDevelopmentEventToGraphUpdates(e)!),
      createActivityGraph()
    )
  expect(projectActivityGraphState(graph, agentEvents[0].projectId).tasks[0].runs[0].status).toBe(
    'completed'
  )
})

it('keeps repair and pass receipts distinct on replay without counting tests or accepted tasks', () => {
  const manifest = buildHarness({
    goal: 'private-goal',
    agent: 'codex',
    reviewer: 'claude',
    acceptance: 'private-check'
  })
  const plan = {
    digest: 'a'.repeat(64),
    manifest: {
      ...manifest,
      repair: { maxRounds: 1 as const, spec: 'private-fix', retest: 'private-test' }
    }
  }
  const tasks = [
    'implement',
    'test',
    'review',
    'repair_1_fix',
    'repair_1_test',
    'repair_1_review'
  ].map((id, i) => ({
    id,
    taskId: `task_${i}`,
    dispatchId: `ctx_${i}`,
    state: 'succeeded' as const
  }))
  const reviews = ([2, 5] as const).map((i) => ({
    taskId: tasks[i].taskId,
    dispatchId: tasks[i].dispatchId,
    messageId: `msg_${i}`,
    verdict: i === 2 ? ('repair' as const) : ('pass' as const)
  }))
  const view = {
    target: {
      run: 'run_qa',
      worktree: 'identity:wt2:local:one',
      maxParallel: 1,
      digest: plan.digest
    },
    executionDigest: 'e'.repeat(64),
    sessionId: 'private-session',
    revision: 'private-revision',
    queued: null,
    history: [],
    maxStarts: 6,
    maxMinutes: 15,
    tasks,
    reviews,
    phase: 'completed' as const
  }
  const done = reportFromView(plan, view)
  expect(() =>
    reportFromView(plan, {
      ...view,
      reviews: [reviews[0], { ...reviews[1], dispatchId: 'ctx_wrong' }]
    })
  ).toThrow()
  rememberHarnessSnapshot({ ...done, source: 'imported_receipt' })
  expect(useHarnessSnapshots.getState()).toHaveLength(0)
  rememberHarnessSnapshot(
    reportFromView(plan, {
      ...view,
      phase: 'resumable',
      tasks: tasks.slice(0, 3),
      reviews: reviews.slice(0, 1)
    })
  )
  rememberHarnessSnapshot(done)
  rememberHarnessSnapshot(reportFromView(plan, view))
  const { agentEvents } = useHarnessSnapshots.getState()[0]
  const records = agentEvents.filter((e) => e.eventType === 'review.completed')
  expect(records).toMatchObject(
    reviews.map((r) => ({
      actor: { provider: 'claude' },
      taskId: r.taskId,
      sessionId: r.dispatchId,
      payload: {
        provider: 'claude',
        reviewId: r.messageId,
        status: 'completed',
        metadata: { verdict: r.verdict }
      }
    }))
  )
  expect(new Set(agentEvents.map((e) => e.eventId)).size).toBe(8)
  expect(agentEvents).toHaveLength(8)
  expect(JSON.stringify(agentEvents)).not.toMatch(/private-|test\.completed|task\.completed/)
  const graph = [...agentEvents, ...agentEvents].reduce(
    (g, e) => applyActivityGraphUpdate(g, projectDevelopmentEventToGraphUpdates(e)!),
    createActivityGraph()
  )
  const snapshot = projectActivityGraphState(graph, records[0].projectId)
  expect(snapshot.summary.completed).toBe(0)
  expect(snapshot.tasks.filter((t) => t.reviews.completed === 1).map((t) => t.taskId)).toEqual([
    'task_2',
    'task_5'
  ])
})
