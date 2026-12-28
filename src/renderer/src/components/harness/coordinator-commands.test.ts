import type { HarnessManifest } from '../../../../shared/harness/manifest'
import { expect, it } from 'vitest'
import { coordinatorCommands, runInput } from './coordinator-commands'

const target = {
  manifest: {
    version: 1 as const,
    name: 'Review',
    goal: 'Check a candidate',
    tasks: [
      {
        id: 'build',
        agent: 'codex' as const,
        role: 'implement' as const,
        spec: 'Build',
        dependsOn: []
      },
      {
        id: 'review',
        agent: 'codex' as const,
        role: 'review' as const,
        spec: 'Check',
        dependsOn: ['build']
      }
    ]
  },
  file: 'workflow.v1.json',
  run: 'run_123',
  worktree: 'identity:wt2:local:qa-1',
  parallel: '2',
  digest: 'a'.repeat(64),
  receipt: ''
}
const executionDigest = 'b'.repeat(64)
it('extracts only the current nonlegacy Run id and ignores other untrusted fields', () => {
  const run = {
    id: 'run_one',
    legacy: 0,
    consumer_generation: 1,
    objective: 'private',
    command: 'never'
  }
  expect(runInput(' run_one ')).toBe('run_one')
  expect(runInput(JSON.stringify({ ok: true, result: { run } }))).toBe('run_one')
  for (const patch of [
    { legacy: 1 },
    { id: 'run_one;exit' },
    { consumer_generation: -1 },
    { consumer_generation: null }
  ]) {
    expect(runInput(JSON.stringify({ ok: true, result: { run: { ...run, ...patch } } }))).toBe('')
  }
})
const resumeDigest = 'c'.repeat(64)
const bound = {
  run: target.run,
  worktree: target.worktree,
  maxParallel: 2,
  digest: target.digest,
  executionDigest
}
const preview = {
  ...bound,
  effect: 'preview',
  workersStarted: 0,
  checkpoint: 'E:\\safe\\devcrew-run_123'
}
const status = { ...bound, status: 'resumable', resumeDigest, next: 'review' }
const args =
  '--file workflow.v1.json --run run_123 --worktree identity:wt2:local:qa-1 --max-parallel 2 --checkpoint devcrew-run_123'
const initial = {
  report: `orca harness report ${args}`,
  connect: `orca harness connect ${args} --digest ${target.digest} --json`,
  plan: `orca harness plan ${args} --json`,
  status: `orca harness status ${args} --json`
}

const done = { id: 'build', taskId: 'task_1', dispatchId: 'ctx_a', state: 'succeeded' }
const queued = { id: 'review', taskId: 'task_2', state: 'queued' }
const active = { ...queued, state: 'running', dispatchId: 'ctx_b' }
const reviewed = { ...active, state: 'succeeded' }

it('summarizes matching reports, suggesting a command only for a resumable status', () => {
  for (const [phase, tasks, completed] of [
    ['running', [done, active], 1],
    ['paused', [done, queued], 1],
    ['workers_succeeded', [done, reviewed], 2]
  ] as const) {
    expect(pasted({ ...bound, status: phase, tasks })).toEqual({
      ...initial,
      progress: { status: phase, completed, total: 2 }
    })
    expect(pasted({ ...bound, status: phase, tasks, resumeDigest })?.approved).toBeUndefined()
  }
  const progress = pasted(
    {
      ...status,
      tasks: [done, queued],
      budget: { totalStarts: 1, totalEstimatedUsdCents: 45 }
    },
    {
      ...target.manifest,
      limits: { estimate: { maxUsdCents: 90, usdCentsPerStart: { codex: 45 } } }
    }
  )
  expect(progress?.action).toBe('resume')
  expect(progress?.progress).toEqual({
    status: 'resumable',
    completed: 1,
    total: 2,
    totalEstimatedUsdCents: 45
  })
  expect(pasted({ ...status, next: 'repair', tasks: [done, reviewed] })?.invalidReceipt).toBe(true)
})

it('never offers resume after malformed, duplicated or inconsistent task and budget data', () => {
  for (const tasks of [
    null,
    {},
    [],
    [done],
    Array.from({ length: 13 }, (_, index) => ({
      ...queued,
      id: `id_${index}`,
      taskId: `task_${index}`
    })),
    [null, queued],
    [done, active],
    [done, { ...queued, id: done.id }],
    [done, { ...queued, taskId: done.taskId }],
    [done, { ...reviewed, dispatchId: done.dispatchId }],
    [done, { ...queued, dispatchId: 'ctx_b' }],
    [done, { ...queued, id: 'review; command' }],
    [done, { ...queued, taskId: 'ctx_2' }],
    [done, { ...queued, state: 'failed' }],
    [done, { ...queued, state: 'starting' }],
    [{ ...done, dispatchId: undefined }, queued],
    [{ ...done, dispatchId: 'unknown' }, queued],
    [{ ...done, dispatchId: 'ctx_x; injected' }, queued]
  ]) {
    expect(pasted({ ...status, tasks })).toEqual({ ...initial, invalidReceipt: true })
  }
  for (const budget of [
    null,
    [],
    { totalStarts: 2 },
    { totalEstimatedUsdCents: -1 },
    { totalEstimatedUsdCents: 0.5 },
    { totalEstimatedUsdCents: '22' },
    { totalEstimatedUsdCents: Number.MAX_SAFE_INTEGER + 1 }
  ]) {
    expect(pasted({ ...status, tasks: [done, queued], budget })).toEqual({
      ...initial,
      invalidReceipt: true
    })
  }
  for (const report of [
    { status: 'running', tasks: [done, queued] },
    { status: 'workers_succeeded', tasks: [done, queued] },
    { status: 'paused', tasks: [done, active] },
    { ...status, next: 'missing', tasks: [done, queued] },
    { ...status, resumeDigest: undefined, tasks: [done, queued] },
    { status: 'paused', run: 'run_other', tasks: [done, queued] }
  ]) {
    expect(pasted({ ...bound, ...report })).toEqual({ ...initial, invalidReceipt: true })
  }
})

function pasted(result: unknown, manifest: HarnessManifest = target.manifest) {
  return coordinatorCommands({ ...target, manifest, receipt: JSON.stringify({ ok: true, result }) })
}

it('returns only plan and status until a corresponding CLI receipt is pasted', () => {
  expect(coordinatorCommands(target)).toEqual(initial)
  for (const checkpoint of [preview.checkpoint, '/local/qa/devcrew-run_123']) {
    expect(pasted({ ...preview, checkpoint, command: 'malicious string' })).toEqual({
      ...initial,
      action: 'supervise',
      approved: `orca harness supervise ${args} --approve ${executionDigest} --json`
    })
  }
  expect(pasted({ ...status, command: 'do not include', next: 'review; injected' })).toEqual({
    ...initial,
    invalidReceipt: true
  })
  expect(pasted({ ...status, tasks: [done, queued], command: 'do not include' })?.approved).toEqual(
    `orca harness resume ${args} --approve ${resumeDigest} --json`
  )
  expect(coordinatorCommands({ ...target, linux: true })?.status).toBe(
    `orca-ide harness status ${args} --json`
  )
})

it('rejects unsafe local command arguments and Windows device names', () => {
  for (const file of [
    '../x.json',
    'C:\\x.json',
    'space name.json',
    '--fake.json',
    'con.json',
    'COM3.backup.json',
    'lpt1.JSON',
    'nul.json',
    'a.exe',
    'x$var.json',
    'x\n.json',
    'x&y.json',
    'x;y.json',
    'a.json\n',
    'x"y.json',
    'x%PATH%.json',
    '文件.json',
    `${'a'.repeat(251)}.json`
  ]) {
    expect(coordinatorCommands({ ...target, file })).toBeNull()
  }
  for (const patch of [
    { run: 'run_abc;exit' },
    { run: 'run_' },
    { worktree: 'identity:wt2:ssh:qa-1' },
    { worktree: 'current' },
    { parallel: '5' },
    { parallel: '1\n' },
    { digest: 'a'.repeat(63) }
  ]) {
    expect(coordinatorCommands({ ...target, ...patch })).toBeNull()
  }
})

it('refuses stale bindings and malformed digest fields for both actions', () => {
  for (const input of [preview, status]) {
    for (const patch of [
      { run: 'run_456' },
      { worktree: 'identity:wt2:local:other' },
      { maxParallel: 1 },
      { maxParallel: '2' },
      { digest: resumeDigest },
      { executionDigest: executionDigest.toUpperCase() },
      { executionDigest: [executionDigest] },
      { executionDigest: 'bad' },
      { pauseAfter: 1 }
    ]) {
      expect(pasted({ ...input, ...patch })).toEqual({ ...initial, invalidReceipt: true })
    }
  }
  for (const bad of [
    { ...preview, effect: 'tasks_created' },
    { ...preview, workersStarted: 1 },
    { ...preview, checkpoint: '/local/wrong' },
    { ...preview, checkpoint: undefined },
    { ...status, status: 'running' },
    { ...status, resumeDigest: undefined },
    { ...status, resumeDigest: `${resumeDigest}; exit` },
    { ...preview, ...status }
  ]) {
    expect(pasted(bad)).toEqual({ ...initial, invalidReceipt: true })
  }
})

it('requires successful CLI JSON and caps input at 256 KiB of UTF-8', () => {
  const valid = JSON.stringify({ ok: true, result: preview })
  const full = valid.padEnd(256 * 1024)
  expect(coordinatorCommands({ ...target, receipt: full })?.action).toBe('supervise')
  for (const receipt of [
    `${full} `,
    ' ',
    'null',
    '[',
    '{}',
    JSON.stringify(preview),
    JSON.stringify({ ok: false, result: preview }),
    JSON.stringify({ ok: true, result: preview, oversized: '例'.repeat(90000) })
  ]) {
    expect(coordinatorCommands({ ...target, receipt })).toEqual({
      ...initial,
      invalidReceipt: true
    })
  }
})

it('checks task identity, order and unmet dependencies against the reviewed workflow', () => {
  for (const tasks of [
    [{ ...done, id: 'another' }, queued],
    [queued, done],
    [{ ...done, state: 'queued', dispatchId: undefined }, queued],
    [{ ...done, state: 'queued', dispatchId: undefined }, reviewed]
  ]) {
    expect(pasted({ ...status, tasks })).toEqual({ ...initial, invalidReceipt: true })
  }
})

it('offers repair only after a matching review requested it', () => {
  const manifest: HarnessManifest = {
    ...target.manifest,
    tasks: [
      target.manifest.tasks[0],
      { id: 'test', role: 'test', spec: 'Test', agent: 'codex', dependsOn: ['build'] },
      { ...target.manifest.tasks[1], dependsOn: ['test'] }
    ],
    repair: { maxRounds: 1, spec: 'Fix', retest: 'Retest' }
  }
  const result = {
    ...status,
    next: 'repair',
    tasks: [done, { ...done, id: 'test', taskId: 'task_3', dispatchId: 'ctx_c' }, reviewed]
  }
  const review = { taskId: 'task_2', dispatchId: 'ctx_b', messageId: 'msg_x', verdict: 'repair' }
  expect(pasted({ ...result, reviews: [review] }, manifest)?.action).toBe('resume')
  expect(pasted(result, manifest)?.invalidReceipt).toBe(true)
  expect(
    pasted({ ...result, reviews: [{ ...review, verdict: 'pass' }] }, manifest)?.invalidReceipt
  ).toBe(true)
})
