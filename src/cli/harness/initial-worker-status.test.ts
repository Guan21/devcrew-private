import { expect, it, vi } from 'vitest'
import { supervise } from './supervise'
import { readHarnessPlan, executionTarget } from './plan'
import { root, fixture, target } from './supervise.test-support'
import type { Observation } from './worker-proof'

async function supervised(update: (value: Observation, index: number) => void, pauseAfter = 2) {
  vi.useFakeTimers()
  let reads = 0
  const f = fixture()
  f.opts.settle = false
  const original = f.call.getMockImplementation()!
  f.call.mockImplementation(async (method, params) => {
    const reply = await original(method, params)
    if (method === 'orchestration.workerShow') {
      const value = reply.result as unknown as Observation
      value.worker.runtimeEpoch = 'runtime'
      value.worker.agentTerminalHandle = 'worker'
      value.worker.startOptions.mode = { mode: 'structured' }
      value.projection.liveness = { verdict: 'unverifiable', reason: 'missing_status' }
      value.projection.attention = { requiresAction: true, categories: ['unverifiable'] }
      update(value, ++reads)
    }
    return reply
  })
  const flags = new Map(
    Object.entries({ ...target, 'max-parallel': pauseAfter === Infinity ? '1' : '2' })
  )
  const context = { cwd: root, flags, client: f.client, json: true }
  const plan = readHarnessPlan(root, target.file)
  const stage = async () => {
    for (const [i, task] of plan.manifest.tasks.entries()) {
      const deps = task.dependsOn.map(
        (id) => `task_${plan.manifest.tasks.findIndex((t) => t.id === id)}`
      )
      await f.call('orchestration.taskCreate', {
        taskTitle: `[${task.role}] ${task.id}`,
        spec: task.spec,
        ...(deps.length ? { deps: JSON.stringify(deps) } : {})
      })
      expect(f.rows[i].id).toBe(`task_${i}`)
    }
    return { tasks: plan.manifest.tasks.map((t, i) => ({ id: t.id, taskId: f.rows[i].id })) }
  }
  const control = {
    verify: vi.fn(),
    pause: async () => reads >= pauseAfter,
    unverifiable: vi.fn().mockResolvedValue(undefined)
  }
  const pending = supervise(
    context,
    plan,
    executionTarget(context, plan),
    'term_qa',
    stage,
    'supervise',
    control
  ).catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(7000)
  expect(f.launches).toEqual(['task_0'])
  expect(f.call.mock.calls.filter(([m]) => m === 'orchestration.taskCreate')).toHaveLength(3)
  return { reads, result: await pending, f }
}

function live(value: Observation) {
  value.projection.liveness = { verdict: 'live' }
  value.projection.attention = { requiresAction: false, categories: [] }
}

it('revalidates a fresh structured dispatch until the first status arrives without scheduling another task', async () => {
  const { reads, result, f } = await supervised((value, index) => {
    if (index === 4) {
      expect(performance.now()).toBeGreaterThanOrEqual(2000)
      live(value)
    }
  }, 4)
  expect(reads).toBe(4)
  expect(result).toMatchObject({ status: 'paused', reason: 'desktop_pause' })
  const calls = f.call.mock.calls.map(([name]) => name)
  expect(
    calls.slice(
      calls.indexOf('orchestration.workerShow') + 1,
      calls.lastIndexOf('orchestration.workerShow')
    )
  ).toContain('orchestration.runCurrent')
})
it('bounds absent first-status reads and leaves liveness unverifiable', async () => {
  const { reads, result } = await supervised(() => {}, Infinity)
  expect(reads).toBe(4)
  expect(result).toMatchObject({ data: { reason: 'worker_unverifiable', gap: 'missing_status' } })
})
it('honors a desktop pause while waiting for the first status', async () => {
  const { reads, result } = await supervised(() => {}, 1)
  expect(reads).toBe(1)
  expect(result).toMatchObject({ status: 'paused', reason: 'desktop_pause' })
})
it.each([
  'approval',
  'attention',
  'terminal',
  'stale',
  'unverified',
  'unknown',
  'runtime',
  'handle',
  'remote',
  'stage',
  'identity'
] as const)('never retries %s', async (fault) => {
  const { reads, result } = await supervised((v) => {
    if (fault === 'approval') {
      v.projection.attention.categories.push('approval')
    }
    if (fault === 'attention') {
      v.projection.attention.categories.push('other')
    }
    if (fault === 'terminal') {
      v.worker.startOptions.mode = { mode: 'terminal' }
    }
    if (fault === 'stale') {
      v.projection.liveness.reason = 'stale_status'
    }
    if (fault === 'unverified') {
      v.observation!.exactWorker = false
    }
    if (fault === 'unknown') {
      v.observation!.status = 'unverifiable'
    }
    if (fault === 'runtime') {
      v.worker.runtimeEpoch = 'another'
    }
    if (fault === 'handle') {
      v.worker.agentTerminalHandle = 'foreign'
    }
    if (fault === 'remote') {
      v.projection.host.kind = 'remote'
    }
    if (fault === 'stage') {
      v.worker.stage = 'started'
    }
    if (fault === 'identity') {
      v.dispatch.taskId = 'different'
    }
  })
  expect(reads).toBe(1)
  expect(result).toMatchObject({ code: 'harness_supervision_paused' })
})
it('does not reopen the grace period after a live reading', async () => {
  const { reads, result } = await supervised((v, i) => {
    if (i === 1) {
      live(v)
    }
  }, Infinity)
  expect(reads).toBe(2)
  expect(result).toMatchObject({ data: { reason: 'worker_unverifiable', gap: 'missing_status' } })
})

it('rejects a different terminal after the initial wait', async () => {
  const { reads, result } = await supervised((v, i) => {
    if (i === 2) {
      live(v)
      v.dispatch.assigneeHandle = v.worker.agentTerminalHandle = 'changed'
    }
  })
  expect(reads).toBe(2)
  expect(result).toMatchObject({ data: { reason: 'worker_identity' } })
})
it('keeps a request for approval authoritative on a retry', async () => {
  const { reads, result } = await supervised((v, i) => {
    if (i === 2) {
      live(v)
      v.observation!.agentWait = { reason: 'approval' }
    }
  })
  expect(reads).toBe(2)
  expect(result).toMatchObject({ data: { reason: 'human_input' } })
})
it('does not accept a first-status retry after the hard deadline', async () => {
  const { reads, result } = await supervised((v, i) => {
    if (i === 2) {
      live(v)
      vi.advanceTimersByTime(4_000)
    }
  })
  expect(reads).toBe(2)
  expect(result).toMatchObject({ data: { reason: 'worker_unverifiable', gap: 'missing_status' } })
})
