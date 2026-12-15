import { describe, expect, it } from 'vitest'
import { parseHarness } from './manifest'
import { reportFromReceipt, reportMarkdown, reportFromView } from './report'
import type { HarnessView } from './control'
const manifest = parseHarness(
  JSON.stringify({
    version: 1,
    name: 'private-workflow',
    goal: 'private-goal',
    tasks: [
      { id: 'build', role: 'implement', spec: 'private-spec', agent: 'codex', dependsOn: [] },
      { id: 'test', role: 'test', spec: 'verify', agent: 'codex', dependsOn: ['build'] },
      { id: 'review', role: 'review', spec: 'inspect', agent: 'claude', dependsOn: ['test'] }
    ],
    repair: { maxRounds: 1, spec: 'fix', retest: 'retest' },
    limits: { estimate: { maxUsdCents: 70, usdCentsPerStart: { codex: 20, claude: 25 } } }
  })
)
const plan = { manifest, digest: 'a'.repeat(64) }
const target = {
  run: 'run_example',
  worktree: 'identity:wt2:local:one',
  maxParallel: 1,
  digest: plan.digest
}
const tasks = ['build', 'test', 'review', 'repair_1_fix', 'repair_1_test', 'repair_1_review'].map(
  (id, i) => ({ id, taskId: `task_${i}`, dispatchId: `ctx_${i}`, state: 'succeeded' as const })
)
const reviews = ([2, 5] as const).map((i) => ({
  taskId: tasks[i].taskId,
  dispatchId: tasks[i].dispatchId,
  messageId: `msg_${i}`,
  verdict: i === 2 ? ('repair' as const) : ('pass' as const)
}))
const result = {
  ...target,
  executionDigest: 'b'.repeat(64),
  status: 'workers_succeeded',
  tasks,
  reviews,
  acceptance: 'not_evaluated',
  budget: { totalStarts: 6, totalEstimatedUsdCents: 130 }
}
function from(patch: Record<string, unknown> = {}) {
  return reportFromReceipt(plan, JSON.stringify({ ok: true, result: { ...result, ...patch } }))
}
describe('portable execution reports', () => {
  it('reopens saved reports as unverified snapshots without importing private evidence or authority', () => {
    const r = from()
    const external = {
      ...r,
      source: 'rechecked_checkpoint',
      receipts: [{ workerSummary: 'private-marker' }]
    }
    for (const data of [external, { ok: true, result: external }]) {
      const reopened = reportFromReceipt(plan, JSON.stringify(data))
      expect(reopened.tasks).toEqual(r.tasks)
      expect(reopened.source).toBe('imported_receipt')
      expect(JSON.stringify(reopened)).not.toContain('private-marker')
    }
    for (const bad of [
      { completed: 3 },
      { repairRounds: 0 },
      { version: 2 },
      { acceptance: 'approved' },
      { tasks: r.tasks.map((t, i) => (i === 0 ? { ...t, agent: 'claude' } : t)) }
    ]) {
      expect(() => reportFromReceipt(plan, JSON.stringify({ ...r, ...bad }))).toThrow()
    }
  })
  it('rejects estimated totals or repair batches before their prerequisite review', () => {
    const premature = tasks.map((t, i) =>
      i < 2 ? t : { id: t.id, taskId: t.taskId, state: 'queued' }
    )
    expect(() =>
      from({ tasks: premature, reviews: [], status: 'paused', budget: { totalStarts: 2 } })
    ).toThrow()
    expect(() =>
      from({
        tasks: tasks.slice(0, 3),
        reviews: [{ ...reviews[0], verdict: 'pass' }],
        status: 'completed',
        budget: { totalStarts: 3 }
      })
    ).toThrow()
  })
  it('does not infer a live worker before the coordinator has dispatched it', () => {
    const view: HarnessView = {
      target,
      sessionId: 'one',
      revision: 'version',
      queued: null,
      history: [],
      maxStarts: 6,
      maxMinutes: 15,
      executionDigest: result.executionDigest,
      phase: 'running',
      tasks: tasks.slice(0, 3).map((t) => ({ id: t.id, taskId: t.taskId, state: 'queued' }))
    }
    expect(reportFromView(plan, view)).toMatchObject({
      totalStarts: 0,
      completed: 0,
      phase: 'running'
    })
  })
  it('projects the reviewed order and cumulative estimates without private or executable data', () => {
    const report = from({
      source: 'rechecked_checkpoint',
      resumeDigest: 'c'.repeat(64),
      command: 'private-command',
      prompt: 'private-message',
      budget: { totalStarts: 6, totalEstimatedUsdCents: 130, actualUsd: 40 }
    })
    expect(report).toMatchObject({
      source: 'imported_receipt',
      phase: 'completed',
      acceptance: 'not_evaluated',
      completed: 6,
      repairRounds: 1,
      totalEstimatedUsdCents: 130,
      actualCost: 'unavailable',
      testOutcome: 'not_evaluated'
    })
    expect(report.tasks[4]).toMatchObject({ id: 'repair_1_test', role: 'test', agent: 'codex' })
    expect(report.tasks[5].review?.verdict).toBe('pass')
    const md = reportMarkdown(report)
    expect(md).toContain('repair_1_fix')
    expect(md).toContain('msg_5')
    expect(md).toContain('not_evaluated')
    expect(JSON.stringify(report) + md).not.toMatch(/private-|resumeDigest|actualUsd|c{64}/)
  })
  it('preserves a valid pause before repair and never includes a resume grant', () => {
    const report = from({
      tasks: tasks.slice(0, 3),
      reviews: reviews.slice(0, 1),
      status: 'resumable',
      next: 'repair',
      budget: { totalStarts: 3, totalEstimatedUsdCents: 65 },
      resumeDigest: 'f'.repeat(64)
    })
    expect(report.phase).toBe('resumable')
    expect(report.repairRounds).toBe(0)
    expect(report.tasks.at(-1)?.review?.verdict).toBe('repair')
    expect(JSON.stringify(report)).not.toContain('f'.repeat(64))
    expect(
      from({
        tasks: tasks.slice(0, 3),
        reviews: reviews.slice(0, 1),
        status: 'paused',
        budget: { totalStarts: 3 }
      }).phase
    ).toBe('paused')
  })
  it('rejects inconsistent receipts, failed envelopes and unsupported sizes', () => {
    for (const patch of [
      { digest: 'd'.repeat(64) },
      { worktree: 'current' },
      { executionDigest: 'bad' },
      { status: 'ready' },
      { tasks: tasks.slice(0, 4) },
      { tasks: tasks.map((t, i) => (i === 1 ? { ...t, dispatchId: 'ctx_0' } : t)) },
      {
        tasks: tasks.map((t, i) => (i === 0 ? { ...t, state: 'queued', dispatchId: undefined } : t))
      },
      { tasks: tasks.map((t, i) => (i === 4 ? { ...t, id: 'forged' } : t)) },
      { reviews: [] },
      { reviews: [{ ...reviews[0], verdict: 'pass' }, reviews[1]] },
      { reviews: [reviews[0], { ...reviews[1], dispatchId: 'ctx_other' }] },
      { reviews: [reviews[0], { ...reviews[1], verdict: 'repair' }] },
      { budget: { totalStarts: 7 } },
      { budget: { totalEstimatedUsdCents: 1 } },
      { acceptance: 'passed' }
    ]) {
      expect(() => from(patch)).toThrow()
    }
    for (const dirty of [
      '{',
      JSON.stringify({ ok: false, result }),
      ' '.repeat(262145) + JSON.stringify({ ok: true, result })
    ]) {
      expect(() => reportFromReceipt(plan, dirty)).toThrow()
    }
  })
  it('exports a live unverified snapshot without turning old attempts into success', () => {
    const view: HarnessView = {
      target,
      sessionId: 'private-session',
      revision: 'private-revision',
      queued: null,
      history: [],
      maxStarts: 6,
      maxMinutes: 15,
      executionDigest: result.executionDigest,
      phase: 'unverifiable',
      gap: 'identity',
      tasks: [
        { ...tasks[0], state: 'unverifiable' },
        { id: 'test', taskId: 'task_1', state: 'queued' },
        { id: 'review', taskId: 'task_2', state: 'queued' }
      ]
    }
    const report = reportFromView(plan, view)
    expect(report).toMatchObject({
      source: 'desktop_snapshot',
      phase: 'unverifiable',
      gap: 'identity',
      completed: 0
    })
    expect(JSON.stringify(report)).not.toContain('private')
  })
})
