import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { connectDesktop } from '../../src/cli/harness/connect'
import { executionTarget, readHarnessPlan } from '../../src/cli/harness/plan'
import { fixture, root, source, target } from '../../src/cli/harness/supervise.test-support'
import { HarnessControl } from '../../src/main/harness/control'
import { harnessPulseSchema, type HarnessView } from '../../src/shared/harness/control'
import { RUNTIME_CAPABILITIES } from '../../src/shared/protocol-version'

vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
}))

// Exercise the actual local protocol in both directions, including the loss of undefined keys on the wire.
it.each(['ready', 'resumable'] as const)(
  'recovers an expired %s window without replaying the original approval',
  async (phase) => {
    vi.useFakeTimers()
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
    const main = new HarnessControl()
    const events = vi.fn()
    const dispose = main.onPendingChange(events)
    const dir = mkdtempSync(join(root, 'approval-flow-'))
    const checkpoint = join(dir, 'checkpoint')
    if (phase === 'resumable') {
      mkdirSync(checkpoint)
    }
    const file = join(dir, 'workflow.json')
    writeFileSync(file, JSON.stringify({ ...source, limits: { maxStarts: 1, maxMinutes: 10 } }))
    const plan = readHarnessPlan(root, file)
    const flags = new Map(Object.entries({ ...target, file, checkpoint, digest: plan.digest }))
    const f = fixture()
    const fallback = f.call.getMockImplementation()!
    f.call.mockImplementation(async (method, p) => {
      const answer = await fallback(method, p)
      if (method === 'status.get') {
        Object.assign(answer.result, { capabilities: RUNTIME_CAPABILITIES })
      }
      if (method === 'orchestration.harnessPulse') {
        const input = harnessPulseSchema.parse(JSON.parse(JSON.stringify(p)))
        const reply = main.pulse(input, 'test-authority', undefined, { runtimeId: 'runtime' })
        return { ...answer, result: JSON.parse(JSON.stringify(reply)) }
      }
      return answer
    })
    const start = vi.fn()
    const execute = async (_: unknown, mode: string) => {
      if (mode === 'status') {
        return { status: 'resumable', next: 'test', resumeDigest: 'd'.repeat(64), tasks: [] }
      }
      start(mode)
      return { status: 'workers_succeeded', tasks: [] }
    }
    const context = { cwd: root, client: f.client, flags, json: true }
    const decision = ({ target, sessionId, revision }: HarnessView) => ({
      target,
      sessionId,
      revision
    })
    try {
      const outcome = connectDesktop(context, plan, executionTarget(context, plan), execute).catch(
        (e) => e
      )
      await vi.advanceTimersByTimeAsync(100)
      const first = main.pending()[0]
      expect(first.view.phase).toBe(phase)
      expect(JSON.parse(first.manifest)).toEqual(plan.manifest)
      expect(events).toHaveBeenCalledTimes(1)
      expect(start).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(601500)
      const expired = main.pending()[0]
      expect(expired.retryUntil).toBe(first.view.waitUntil! + 120000)
      expect(main.snapshot(first.view.target)).toBeNull()
      const type = phase === 'ready' ? 'start' : 'resume'
      expect(main.queue({ ...decision(first.view), type }, () => true)).toBeNull()
      expect(main.requestRetry(decision(first.view), () => true)).toBe(false)
      expect(main.requestRetry(decision(expired.view), () => true)).toBe(true)
      await vi.advanceTimersByTimeAsync(2000)
      const renewed = main.pending()[0].view
      expect(renewed.revision).not.toBe(first.view.revision)
      expect(renewed.waitUntil).toBeGreaterThan(Date.now())
      expect(start).not.toHaveBeenCalled()
      expect(main.queue({ ...decision(first.view), type }, () => true)).toBeNull()
      expect(main.queue({ ...decision(renewed), type }, () => true)?.queued).toBe(type)
      await vi.advanceTimersByTimeAsync(2000)
      expect(await outcome).toMatchObject({ status: 'workers_succeeded' })
      expect(start).toHaveBeenCalledExactlyOnceWith(type === 'start' ? 'supervise' : 'resume')
      expect(main.pending()).toEqual([])
    } finally {
      dispose()
      stderr.mockRestore()
    }
  }
)
