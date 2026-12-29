import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { HarnessPulse } from '../../shared/harness/control'
import { RuntimeClientError } from '../runtime/types'
import { connectDesktop } from './connect'
import { executionTarget, readHarnessPlan } from './plan'
import { fixture, root, target } from './supervise.test-support'

// Route the polling delay through Vitest's virtual clock as well as performance.now().
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
}))

function connect(
  phase: 'ready' | 'resumable' | 'blocked',
  decision: (pulse: HarnessPulse) => string,
  beforeConnect?: (f: ReturnType<typeof fixture>) => void
) {
  const f = fixture((pulse) => {
    expect(pulse.phase).toBe(phase)
    return decision(pulse)
  })
  beforeConnect?.(f)
  const dir = mkdtempSync(join(root, 'timeout-'))
  const checkpoint = phase === 'ready' ? join(dir, 'new') : dir
  const plan = readHarnessPlan(root, target.file)
  const flags = new Map(Object.entries({ ...target, checkpoint, digest: plan.digest }))
  const context = { cwd: root, json: true, flags, client: f.client }
  const execute = vi.fn(async () => ({
    status: phase === 'blocked' ? 'running' : 'resumable',
    resumeDigest: phase === 'blocked' ? undefined : 'a'.repeat(64),
    tasks: []
  }))
  const pending = connectDesktop(context, plan, executionTarget(context, plan), execute)
  return { pending, execute, f }
}

it.each([
  ['ready', 'desktop_approval_timeout', 'start approval'],
  ['resumable', 'desktop_approval_timeout', 'resume approval'],
  ['blocked', 'worker_wait_timeout', 'worker progress']
] as const)(
  'explains the ten-minute %s timeout without any new dispatch',
  async (phase, reason, message) => {
    vi.useFakeTimers()
    const { pending, execute, f } = connect(phase, () => 'wait')
    const settled = vi.fn()
    const outcome = pending.catch((error: unknown) => {
      settled()
      return error
    })
    await vi.advanceTimersByTimeAsync(599_999)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await outcome).toMatchObject({
      code: 'harness_control_unavailable',
      data: { reason, phase, timeoutMs: 600_000 },
      message: expect.stringContaining(message)
    })
    expect(execute.mock.calls.every((args: unknown[]) => args[1] === 'status')).toBe(true)
    expect(f.rows).toEqual([])
    expect(f.launches).toEqual([])
  }
)

it('rejects a late approval even if the desktop returns start', async () => {
  vi.useFakeTimers()
  const { pending, execute } = connect('ready', () => {
    vi.advanceTimersByTime(600_000)
    return 'start'
  })
  await expect(pending).rejects.toMatchObject({
    code: 'harness_control_unavailable',
    data: { reason: 'desktop_approval_timeout', phase: 'ready' }
  })
  expect(execute).not.toHaveBeenCalled()
})

it('keeps unexpected control replies separate from approval expiry', async () => {
  const { pending } = connect('ready', () => 'resume')
  await expect(pending).rejects.toMatchObject({
    code: 'harness_control_unavailable',
    data: undefined
  })
})

it('publishes one bounded deadline without resetting it at each poll', async () => {
  vi.useFakeTimers()
  const deadline = Date.now() + 600_000
  const seen: number[] = []
  const { pending } = connect('ready', (pulse) => {
    seen.push(pulse.waitUntil!)
    return seen.length === 2 ? 'resume' : 'wait'
  })
  const rejected = expect(pending).rejects.toMatchObject({ code: 'harness_control_unavailable' })
  await vi.advanceTimersByTimeAsync(1801)
  await rejected
  expect(seen).toEqual([deadline, deadline])
})

it.each([
  ['runtime_unavailable', 'coordinator_disconnected'],
  ['runtime_timeout', 'coordinator_disconnected'],
  ['consumer_fenced', 'approval_invalidated'],
  ['harness_runtime_mismatch', 'runtime_changed']
])(
  'distinguishes %s without retrying a launch or disclosing the runtime response',
  async (code, reason) => {
    const { pending, execute } = connect('ready', () => {
      throw new RuntimeClientError(code, 'secret')
    })
    if (code === 'consumer_fenced') {
      await expect(pending).rejects.toThrow(/launch proof/)
    }
    await expect(pending).rejects.toMatchObject({
      code: 'harness_control_unavailable',
      data: { reason },
      message: expect.not.stringContaining('secret')
    })
    expect(execute).not.toHaveBeenCalled()
  }
)

it('starts a fresh approval clock once the active dispatch settles', async () => {
  vi.useFakeTimers()
  const deadlines: number[] = []
  const f = fixture((p) => {
    deadlines.push(p.waitUntil!)
    return p.phase === 'resumable' ? 'start' : 'wait'
  })
  const checkpoint = mkdtempSync(join(root, 'wait-'))
  const plan = readHarnessPlan(root, target.file)
  const flags = new Map(Object.entries({ ...target, checkpoint, digest: plan.digest }))
  const context = { cwd: root, json: true, flags, client: f.client }
  const execute = vi.fn(async () =>
    deadlines.length
      ? { status: 'resumable', next: 'test', resumeDigest: 'd'.repeat(64), tasks: [] }
      : { status: 'running', tasks: [] }
  )
  const call = connectDesktop(context, plan, executionTarget(context, plan), execute)
  const rejected = expect(call).rejects.toMatchObject({ code: 'harness_control_unavailable' })
  await vi.advanceTimersByTimeAsync(1801)
  await rejected
  expect(deadlines[1] - deadlines[0]).toBe(1800)
  expect(f.launches).toEqual([])
})

it.each(['ready', 'blocked', 'resumable'] as const)(
  'distinguishes a lost %s pulse from its last confirmed reply',
  async (phase) => {
    vi.useFakeTimers()
    const { pending, f } = connect(phase, (pulse) => {
      if (pulse.seq === 1) {
        return 'wait'
      }
      throw new RuntimeClientError('runtime_timeout', 'private details', {
        seq: 999,
        token: 'secret',
        operation: 'fake'
      })
    })
    const outcome = pending.catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1801)
    const error = await outcome
    expect(error).toMatchObject({
      code: 'harness_control_unavailable',
      message: expect.not.stringContaining('private')
    })
    expect((error as RuntimeClientError).data).toEqual({
      reason: 'coordinator_disconnected',
      runtimeCode: 'runtime_timeout',
      operation: 'orchestration.harnessPulse',
      phase,
      seq: 2,
      lastConfirmedPulse: { phase, seq: 1 }
    })
    expect(
      f.call.mock.calls.filter(([method]) => method === 'orchestration.harnessPulse')
    ).toHaveLength(2)
    expect(f.launches).toHaveLength(0)
  }
)

it.each([
  'orchestration.runCurrent',
  'worktree.show',
  'orchestration.gateList',
  'orchestration.taskList'
])('identifies a failed initial %s call before a heartbeat', async (operation) => {
  const { pending, execute } = connect(
    'ready',
    () => 'start',
    (f) => {
      const original = f.call.getMockImplementation()!
      f.call.mockImplementation(async (method, params) => {
        if (method === operation) {
          throw new RuntimeClientError('runtime_unavailable', 'private request', { data: 'secret' })
        }
        return original(method, params)
      })
    }
  )
  const error = await pending.catch((e: unknown) => e)
  expect((error as RuntimeClientError).data).toEqual({
    reason: 'coordinator_disconnected',
    runtimeCode: 'runtime_unavailable',
    operation,
    phase: 'binding',
    seq: 0
  })
  expect(execute).not.toHaveBeenCalled()
})

it('preserves the last confirmed pulse if revalidation fails after approval', async () => {
  let reads = 0
  const { pending, execute } = connect(
    'ready',
    () => 'start',
    (f) => {
      const original = f.call.getMockImplementation()!
      f.call.mockImplementation(async (method, params) => {
        if (method === 'worktree.show' && ++reads === 2) {
          throw new RuntimeClientError('runtime_timeout', 'private request')
        }
        return original(method, params)
      })
    }
  )
  await expect(pending).rejects.toMatchObject({
    data: {
      reason: 'coordinator_disconnected',
      runtimeCode: 'runtime_timeout',
      operation: 'worktree.show',
      phase: 'revalidate',
      seq: 1,
      lastConfirmedPulse: { phase: 'ready', seq: 1 }
    }
  })
  expect(execute).not.toHaveBeenCalled()
})
