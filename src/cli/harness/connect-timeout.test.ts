import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectDesktop } from './connect'
import { executionTarget, readHarnessPlan } from './plan'
import { fixture, root, target } from './supervise.test-support'

// Route the polling delay through Vitest's virtual clock as well as performance.now().
vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
}))

function connect(phase: 'ready' | 'resumable' | 'blocked', decision: () => string) {
  const f = fixture((pulse) => {
    expect(pulse.phase).toBe(phase)
    return decision()
  })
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
