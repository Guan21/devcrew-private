import type { HarnessPulse } from '../../shared/harness/control'
import { expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { RuntimeClientError } from '../runtime/types'
import { fixture, cli, root, source, target } from './supervise.test-support'

async function execute(f: ReturnType<typeof fixture>, parallel = '1') {
  const flags = { ...target, 'max-parallel': parallel }
  const { executionDigest } = await cli('plan', flags, f)
  return cli('supervise', { ...flags, approve: executionDigest }, f)
}

it('only starts after the desktop approves, pauses at a dispatch boundary and resumes without repeats', async () => {
  const phases: string[] = []
  let paused = false
  const f = fixture((p) => {
    phases.push(p.phase)
    if (p.phase === 'ready') {
      expect(f.rows).toHaveLength(0)
      return 'start'
    }
    if (p.phase === 'running' && !paused && p.tasks[0]?.state === 'succeeded') {
      paused = true
      return 'pause'
    }
    if (p.phase === 'resumable') {
      expect(f.launches).toEqual(['task_0'])
      expect(p.resumeDigest).toMatch(/^[a-f0-9]{64}$/)
      return 'resume'
    }
    return 'wait'
  })
  const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
  const { digest } = await cli('plan', flags, f)
  const result = await cli('connect', { ...flags, digest }, f)
  expect(result.status).toBe('workers_succeeded')
  expect(phases[0]).toBe('ready')
  expect(phases).toContain('resumable')
  expect(phases.at(-1)).toBe('completed')
  expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
  expect(f.rows).toHaveLength(3)
})
it('checks for file drift after approval and before task creation', async () => {
  const flags = limited({ maxStarts: 2 })
  const f = fixture(() => {
    writeFileSync(flags.file, JSON.stringify(source))
    return 'start'
  })
  const { digest } = await cli('plan', flags, f)
  await expect(cli('connect', { ...flags, digest }, f)).rejects.toMatchObject({
    code: 'harness_control_unavailable'
  })
  expect(f.rows).toEqual([])
})
it('publishes an inspection-only receipt when worker evidence disappears', async () => {
  const records: HarnessPulse[] = []
  const f = fixture((p) => {
    records.push(structuredClone(p))
    return p.phase === 'ready' ? 'start' : 'wait'
  })
  f.opts.settle = false
  f.opts.invalidObservation = true
  const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
  const { digest } = await cli('plan', flags, f)
  await expect(cli('connect', { ...flags, digest }, f)).rejects.toMatchObject({
    data: { reason: 'worker_unverifiable' }
  })
  expect(records.at(-1)).toMatchObject({ phase: 'unverifiable', gap: 'identity' })
  expect(records.at(-1)?.tasks[0]).toMatchObject({
    taskId: 'task_0',
    dispatchId: 'ctx_task_0',
    state: 'unverifiable'
  })
  expect(f.launches).toEqual(['task_0'])
})
it('refuses stale, malformed or dropped desktop control before launching a worker', async () => {
  for (const fault of ['bad', 'lost', 'stale', 'wrongAction']) {
    const f = fixture((p) => {
      if (fault === 'bad') {
        return 'bad'
      }
      if (fault === 'wrongAction') {
        return 'resume'
      }
      if (p.phase === 'ready') {
        return 'start'
      }
      throw new Error('lost')
    })
    const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
    const { digest } = await cli('plan', flags, f)
    await expect(
      cli('connect', { ...flags, digest: fault === 'stale' ? 'b'.repeat(64) : digest }, f)
    ).rejects.toThrow()
    expect(f.launches).toEqual([])
    if (fault !== 'lost') {
      expect(f.rows).toHaveLength(0)
    }
  }
})

it('requires separate execution approval bound to plan, Run, workspace and parallelism', async () => {
  const f = fixture()
  const p = await cli('plan', target, f)
  expect(p.executionDigest).toMatch(/^[a-f0-9]{64}$/)
  expect(p.executionDigest).not.toBe(p.digest)
  for (const changed of Array<Record<string, string>>(
    { approve: p.digest },
    { run: 'run_other' },
    { worktree: target.worktree.replace('84bf', '74bf') },
    { 'max-parallel': '2' }
  )) {
    await expect(
      cli('supervise', { ...target, approve: p.executionDigest, ...changed }, f)
    ).rejects.toThrow()
  }
  expect(f.call).not.toHaveBeenCalled()
})
it('rejects implicit, remote or invalid placements and out-of-range parallelism', async () => {
  const f = fixture()
  for (const flags of Array<Record<string, string>>(
    { worktree: 'current' },
    { worktree: 'identity:wt2:ssh:host' },
    { 'max-parallel': '0' },
    { 'max-parallel': '5' },
    { 'max-parallel': '1.2' }
  )) {
    await expect(cli('plan', { ...target, ...flags }, f)).rejects.toThrow()
  }
  expect(f.call).not.toHaveBeenCalled()
})
it('places only verified tasks, with the final review after both settled dependencies', async () => {
  const f = fixture()
  const r = await execute(f, '2')
  expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
  expect(r.status).toBe('workers_succeeded')
  expect(r.tasks.map((t: { state: string }) => t.state)).toEqual([
    'succeeded',
    'succeeded',
    'succeeded'
  ])
  expect(
    f.call.mock.calls
      .filter(([name]) => name === 'orchestration.workerStart')
      .map(([, p]) => p.agent)
  ).toEqual(['codex', 'codex', 'claude'])
})
it.each([
  'remote',
  'changeSpec',
  'gate',
  'drift',
  'contradictory',
  'lateGate',
  'fastFailure',
  'foreignHost',
  'human',
  'failed',
  'unconfirmed',
  'wrongProof',
  'unknown'
] as const)('stops on %s without retry or downstream launch', async (flag) => {
  const f = fixture()
  f.opts[flag] = true
  if (flag === 'human') {
    f.opts.settle = false
  }
  const error = await execute(f).catch((e) => e)
  expect(error).toBeInstanceOf(RuntimeClientError)
  expect(f.launches.length).toBe(['remote', 'changeSpec'].includes(flag) ? 0 : 1)
  if (flag === 'remote') {
    expect(f.rows).toHaveLength(0)
  }
  if (flag === 'unknown') {
    expect(error.data).toMatchObject({
      reason: 'runtime_unverified',
      gap: 'worker_start',
      runtimeCode: 'runtime_timeout'
    })
    expect(error.data.requestId).toBe('3cf176bb-cbf1-4169-98ee-7771d20a7fea')
    expect(JSON.stringify(error.data)).not.toContain('sensitive')
  }
})
it('respects concurrency and times out without stopping or replacing active workers', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.opts.settle = false
  const result = execute(f).catch((e) => e)
  await vi.advanceTimersByTimeAsync(910000)
  expect((await result).data.reason).toBe('timeout')
  expect(f.launches).toEqual(['task_0'])
  expect(f.call.mock.calls.some(([name]) => name === 'orchestration.workerStop')).toBe(false)
})
it.each([1, 2, 3, 4, 5, 6])(
  'revalidates post-resume binding read %i without replaying the first worker',
  async (position) => {
    let interrupted = false
    let reads = 0
    let resuming = false
    const f = fixture((p) => {
      if (p.phase === 'ready') {
        return 'start'
      }
      if (p.phase === 'running' && !resuming && p.tasks[0]?.state === 'succeeded') {
        return 'pause'
      }
      if (p.phase === 'resumable') {
        resuming = true
        return 'resume'
      }
      return 'wait'
    })
    const original = f.call.getMockImplementation()!
    f.call.mockImplementation(async (method, params) => {
      if (resuming && method === 'orchestration.gateList' && ++reads === position) {
        interrupted = true
        throw new RuntimeClientError('runtime_unavailable', 'lost read')
      }
      return original(method, params)
    })
    const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
    const { digest } = await cli('plan', flags, f)
    const final = await cli('connect', { ...flags, digest }, f)
    expect(interrupted).toBe(true)
    expect(final.status).toBe('workers_succeeded')
    expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
    expect(f.rows).toHaveLength(3)
  }
)
it.each(['transient', 'persistent'] as const)(
  'handles a %s history read failure before Review without replaying workers',
  async (failure) => {
    let interrupted = 0
    const f = fixture((p) => {
      if (p.phase === 'ready') {
        return 'start'
      }
      if (p.phase === 'running' && p.tasks[1]?.state === 'succeeded' && !interrupted) {
        return 'pause'
      }
      return p.phase === 'resumable' ? 'resume' : 'wait'
    })
    const original = f.call.getMockImplementation()!
    f.call.mockImplementation(async (method, params) => {
      if (
        method === 'orchestration.workerList' &&
        f.launches.length === 2 &&
        (failure === 'persistent' || !interrupted)
      ) {
        interrupted++
        throw new RuntimeClientError('runtime_unavailable', 'private transport detail')
      }
      return original(method, params)
    })
    const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
    const { digest } = await cli('plan', flags, f)
    const request = cli('connect', { ...flags, digest }, f)
    if (failure === 'transient') {
      await expect(request).resolves.toMatchObject({ status: 'workers_succeeded' })
      expect(interrupted).toBe(1)
      expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
    } else {
      await expect(request).rejects.toMatchObject({
        code: 'harness_supervision_paused',
        message: expect.stringContaining('dispatch history'),
        data: {
          reason: 'runtime_unverified',
          gap: 'dispatch_history',
          runtimeCode: 'runtime_unavailable'
        }
      })
      expect(interrupted).toBe(2)
      expect(f.launches).toEqual(['task_0', 'task_1'])
    }
    expect(f.rows).toHaveLength(3)
  }
)
it('retains only bounded fault fields for a lost desktop pulse', async () => {
  const f = fixture((p) => {
    if (p.phase === 'ready') {
      return 'start'
    }
    throw new RuntimeClientError('private-secret', 'private-output', { unsafe: 'secret' })
  })
  const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
  const { digest } = await cli('plan', flags, f)
  const error = await cli('connect', { ...flags, digest }, f).catch((e) => e)
  expect(error.data).toMatchObject({
    reason: 'runtime_unverified',
    gap: 'control',
    runtimeCode: 'other_rpc'
  })
  expect(JSON.stringify(error.data)).not.toContain('private')
  expect(f.launches).toEqual([])
})

it.each(['stageDrift', 'restart'] as const)('stops staging on %s', async (flag) => {
  const f = fixture()
  f.opts[flag] = true
  await expect(execute(f)).rejects.toThrow()
  expect(f.rows).toHaveLength(1)
  expect(f.launches).toHaveLength(0)
})

it('stops rather than scheduling another task on contradictory live observations', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.opts.invalidObservation = true
  f.opts.settle = false
  const action = execute(f, '2').catch((e) => e)
  await vi.advanceTimersByTimeAsync(910000)
  expect((await action).data.reason).toBe('worker_unverifiable')
  expect(f.launches).toEqual(['task_0'])
})

function checkpointFlags() {
  return {
    ...target,
    checkpoint: join(mkdtempSync(join(root, 'case-')), 'journal'),
    'pause-after': '1'
  }
}

async function paused() {
  const f = fixture()
  const flags = checkpointFlags()
  const plan = await cli('plan', flags, f)
  const result = await cli('supervise', { ...flags, approve: plan.executionDigest }, f)
  expect(result.status).toBe('paused')
  expect(f.launches).toEqual(['task_0'])
  return { f, flags, plan }
}

it('previews a bound checkpoint and stop count without touching runtime or disk', async () => {
  const f = fixture()
  const flags = checkpointFlags()
  const plan = await cli('plan', flags, f)
  expect(plan.checkpoint).toBe(flags.checkpoint)
  expect(plan.pauseAfter).toBe(1)
  expect(() => readdirSync(flags.checkpoint)).toThrow()
  await expect(cli('supervise', { ...target, approve: plan.executionDigest }, f)).rejects.toThrow()
  for (const n of ['0', '1.1', '4']) {
    await expect(cli('plan', { ...flags, 'pause-after': n }, f)).rejects.toThrow()
  }
  await expect(cli('plan', { ...target, 'pause-after': '1' }, f)).rejects.toThrow()
  expect(f.call).not.toHaveBeenCalled()
})

it('rechecks prior workers, requires fresh approval and continues exactly once', async () => {
  const { f, flags, plan } = await paused()
  const files = readdirSync(flags.checkpoint)
  f.call.mockClear()
  const state = await cli('status', flags, f)
  expect(state.status).toBe('resumable')
  expect(state).toMatchObject({ worktree: target.worktree, maxParallel: 1 })
  expect(state.resumeDigest).toMatch(/^[a-f0-9]{64}$/)
  expect(state.resumeDigest).not.toBe(plan.executionDigest)
  expect(f.call.mock.calls.some(([m]) => m === 'orchestration.workerShow')).toBe(true)
  expect(readdirSync(flags.checkpoint)).toEqual(files)
  await expect(cli('resume', { ...flags, approve: plan.executionDigest }, f)).rejects.toThrow()
  expect(f.launches).toEqual(['task_0'])
  const args = { ...flags, approve: state.resumeDigest }
  const end = await cli('resume', args, f)
  expect(end.status).toBe('workers_succeeded')
  expect(end.acceptance).toBe('not_evaluated')
  const done = await cli('status', flags, f)
  expect(done.status).toBe('workers_succeeded')
  expect(done.resumeDigest).toBeUndefined()
  await expect(cli('resume', args, f)).rejects.toThrow()
  expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
  expect(f.rows).toHaveLength(3)
})

it.each([
  'drift',
  'gate',
  'restart',
  'wrongProof',
  'changeSpec',
  'foreignHost',
  'contradictory',
  'partial',
  'lateDuplicate',
  'duplicate'
] as const)('blocks resume after %s even with the last approval', async (fault) => {
  const { f, flags } = await paused()
  const { resumeDigest } = await cli('status', flags, f)
  f.opts[fault] = true
  await expect(cli('resume', { ...flags, approve: resumeDigest }, f)).rejects.toThrow()
  expect(f.launches).toEqual(['task_0'])
})

it('refuses an uncertain start, including when the task still appears ready', async () => {
  const f = fixture()
  f.opts.unknown = true
  const flags = checkpointFlags()
  const plan = await cli('plan', flags, f)
  await expect(cli('supervise', { ...flags, approve: plan.executionDigest }, f)).rejects.toThrow()
  await expect(cli('status', flags, f)).rejects.toMatchObject({
    data: { reason: 'checkpoint_incomplete' }
  })
  expect(f.launches).toEqual(['task_0'])
})

it('admits a single concurrent resumer after an interruption with a confirmed start', async () => {
  const f = fixture()
  const flags = { ...target, checkpoint: checkpointFlags().checkpoint }
  const plan = await cli('plan', flags, f)
  f.opts.gate = true
  await expect(
    cli('supervise', { ...flags, approve: plan.executionDigest }, f)
  ).rejects.toMatchObject({ data: { reason: 'decision_gate' } })
  f.opts.gate = false
  const { resumeDigest } = await cli('status', flags, f)
  const args = { ...flags, approve: resumeDigest }
  const attempts = await Promise.allSettled([cli('resume', args, f), cli('resume', args, f)])
  expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1)
  expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
})

it('blocks a different coordinator, a replaced result or a corrupt checkpoint', async () => {
  const { f, flags } = await paused()
  const { resumeDigest } = await cli('status', flags, f)
  const args = { ...flags, approve: resumeDigest }
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_other')
  await expect(cli('resume', args, f)).rejects.toMatchObject({
    data: { reason: 'checkpoint_changed' }
  })
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  const result = f.rows[0].result!
  f.rows[0].result = result.replace('proof', 'forged')
  await expect(cli('resume', args, f)).rejects.toMatchObject({ data: { reason: 'review_message' } })
  f.rows[0].result = result
  writeFileSync(join(flags.checkpoint, 'step-03.json'), '{')
  await expect(cli('resume', args, f)).rejects.toMatchObject({
    data: { reason: 'checkpoint_invalid' }
  })
  expect(f.launches).toEqual(['task_0'])
})

it('never dispatches a queued task with an unexplained prior result', async () => {
  const { f, flags } = await paused()
  const { resumeDigest } = await cli('status', flags, f)
  f.rows[1].result = 'old result'
  await expect(cli('resume', { ...flags, approve: resumeDigest }, f)).rejects.toThrow()
  expect(f.launches).toEqual(['task_0'])
})

it('does not grant resume while a worker remains active', async () => {
  const f = fixture()
  f.opts.settle = false
  f.opts.gate = true
  const flags = checkpointFlags()
  const { executionDigest } = await cli('plan', flags, f)
  await expect(cli('supervise', { ...flags, approve: executionDigest }, f)).rejects.toThrow()
  f.opts.gate = false
  const state = await cli('status', flags, f)
  expect(state.status).toBe('running')
  expect(state.resumeDigest).toBeUndefined()
  await expect(cli('resume', { ...flags, approve: executionDigest }, f)).rejects.toMatchObject({
    data: { reason: 'active_workers' }
  })
  expect(f.launches).toEqual(['task_0'])
})

const estimate = { maxUsdCents: 60, usdCentsPerStart: { codex: 30, claude: 45 } }
function limited(limits: unknown) {
  const { checkpoint } = checkpointFlags()
  const file = `${checkpoint}.json`
  writeFileSync(file, JSON.stringify({ ...source, limits }))
  return { ...target, checkpoint, file }
}

it('binds limits and previews the full estimate without allowing manual or uncheckpointed staging', async () => {
  const f = fixture()
  const flags = limited({ maxStarts: 2, maxMinutes: 4, estimate })
  const plan = await cli('plan', flags, f)
  expect(plan.budgetMs).toBe(240000)
  expect(plan.budget).toMatchObject({
    scope: 'per_approval',
    providerSpendCap: 'unavailable',
    maxStarts: 2,
    maxMinutes: 4,
    maxUsdCents: 60,
    worstCaseEstimatedUsdCents: 105
  })
  await expect(cli('plan', { ...target, file: flags.file }, f)).rejects.toThrow()
  await expect(
    cli('apply', { run: target.run, file: flags.file, approve: plan.digest }, f)
  ).rejects.toThrow()
  writeFileSync(
    flags.file,
    JSON.stringify({ ...source, limits: { maxStarts: 3, maxMinutes: 4, estimate } })
  )
  await expect(cli('supervise', { ...flags, approve: plan.executionDigest }, f)).rejects.toThrow()
  expect(f.call).not.toHaveBeenCalled()
})

it('requires fresh approvals for each start allowance and preserves cumulative totals', async () => {
  const f = fixture()
  const flags = { ...limited({ maxStarts: 1 }), 'max-parallel': '2' }
  const plan = await cli('plan', flags, f)
  const first = await cli('supervise', { ...flags, approve: plan.executionDigest }, f)
  expect(first).toMatchObject({
    status: 'paused',
    reason: 'start_limit',
    next: 'test',
    budget: { startsUsed: 1, startsRemaining: 0, totalStarts: 1 }
  })
  const status = await cli('status', flags, f)
  expect(status.budget).toMatchObject({ startsUsed: 0, startsRemaining: 1, totalStarts: 1 })
  const second = await cli('resume', { ...flags, approve: status.resumeDigest }, f)
  expect(second).toMatchObject({
    status: 'paused',
    reason: 'start_limit',
    next: 'verify',
    budget: { startsUsed: 1, totalStarts: 2 }
  })
  await expect(cli('resume', { ...flags, approve: status.resumeDigest }, f)).rejects.toThrow()
  expect(f.launches).toEqual(['task_0', 'task_1'])
  const final = await cli(
    'resume',
    { ...flags, approve: (await cli('status', flags, f)).resumeDigest },
    f
  )
  expect(final).toMatchObject({
    status: 'workers_succeeded',
    budget: { startsUsed: 1, totalStarts: 3 }
  })
})

it('admits an exact fit and charges a different review estimate only in its approved window', async () => {
  const f = fixture()
  const flags = limited({ estimate })
  const plan = await cli('plan', flags, f)
  const paused = await cli('supervise', { ...flags, approve: plan.executionDigest }, f)
  expect(paused).toMatchObject({
    status: 'paused',
    reason: 'estimate_limit',
    budget: { estimatedUsdCents: 60, remainingUsdCents: 0, totalEstimatedUsdCents: 60 }
  })
  expect(f.launches).toEqual(['task_0', 'task_1'])
  const state = await cli('status', flags, f)
  expect(state.budget).toMatchObject({ estimatedUsdCents: 0, totalEstimatedUsdCents: 60 })
  expect(state.budget.usdCentsPerStart).toEqual({ codex: 30, claude: 45 })
  const final = await cli('resume', { ...flags, approve: state.resumeDigest }, f)
  expect(final).toMatchObject({
    status: 'workers_succeeded',
    budget: { estimatedUsdCents: 45, remainingUsdCents: 15, totalEstimatedUsdCents: 105 }
  })
})

it('charges an in-flight launch before allowing parallel work and stops on its own deadline', async () => {
  vi.useFakeTimers()
  const f = fixture()
  const flags = {
    ...limited({ maxMinutes: 1, estimate: { ...estimate, maxUsdCents: 50 } }),
    'max-parallel': '2'
  }
  const plan = await cli('plan', flags, f)
  f.opts.settle = false
  const result = cli('supervise', { ...flags, approve: plan.executionDigest }, f).catch((e) => e)
  await vi.advanceTimersByTimeAsync(61000)
  expect((await result).data).toMatchObject({
    reason: 'timeout',
    budget: { startsUsed: 1, estimatedUsdCents: 30 }
  })
  expect(f.launches).toEqual(['task_0'])
  expect(f.call.mock.calls.some(([name]) => name === 'orchestration.workerStop')).toBe(false)
})

it('rejects missing rates, impossible limits, fractions, unsupported hard caps and unsafe amounts offline', async () => {
  const f = fixture()
  for (const limits of [
    {},
    { maxMinutes: 0 },
    { maxMinutes: 61 },
    { maxStarts: 4 },
    { maxStarts: 1.2 },
    { maxStarts: '2' },
    { maxUsdCents: 100 },
    { estimate: { ...estimate, usdCentsPerStart: { codex: 20 } } },
    { estimate: { ...estimate, maxUsdCents: 44 } },
    { estimate: { ...estimate, maxUsdCents: Number.MAX_SAFE_INTEGER } },
    { estimate: { ...estimate, usdCentsPerStart: { codex: 0, claude: 1 } } }
  ]) {
    await expect(cli('plan', limited(limits), f)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
  expect(f.call).not.toHaveBeenCalled()
})
