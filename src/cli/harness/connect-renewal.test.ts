import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { HarnessPulse } from '../../shared/harness/control'
import { connectDesktop } from './connect'
import { executionTarget, readHarnessPlan } from './plan'
import { fixture, root, source, target } from './supervise.test-support'

vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
}))

const capability = 'harness.desktop-approval.v1'
const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
afterEach(() => {
  stderr.mockClear()
})

function scenario(
  opts: {
    capability?: boolean
    normalClock?: boolean
    phase?: 'ready' | 'resumable' | 'blocked'
    fault?:
      | 'early'
      | 'late'
      | 'runtime'
      | 'capability'
      | 'lost'
      | 'repeated'
      | 'expiry'
      | 'task'
      | 'checkpoint'
      | 'digest'
      | 'next'
      | 'plan'
      | 'command'
      | 'generation'
      | 'history'
      | 'stale'
  } = {}
) {
  vi.useFakeTimers()
  const phase = opts.phase ?? 'ready'
  const dir = mkdtempSync(join(root, 'renewal-'))
  const checkpoint = join(dir, 'checkpoint')
  if (phase !== 'ready') {
    mkdirSync(checkpoint)
  }
  const file = join(dir, 'workflow.json')
  writeFileSync(file, JSON.stringify(source))
  const plan = readHarnessPlan(root, file)
  const flags = new Map(Object.entries({ ...target, file, checkpoint, digest: plan.digest }))
  const pulses: HarnessPulse[] = []
  let refresh = false
  let rechecked = false
  const f = fixture(() => 'wait')
  const original = f.call.getMockImplementation()!
  const execute = vi.fn(async (_flags: unknown, mode: string) => {
    if (mode !== 'status') {
      return { status: 'workers_succeeded', tasks: [] }
    }
    if (phase === 'blocked') {
      return { status: 'running', tasks: [] }
    }
    return {
      status: 'resumable',
      next: refresh && opts.fault === 'next' ? 'review' : 'test',
      resumeDigest: (refresh && opts.fault === 'digest' ? 'b' : 'a').repeat(64),
      tasks: []
    }
  })
  f.call.mockImplementation(async (method, params) => {
    const response = await original(method, params)
    if (method === 'status.get') {
      rechecked = refresh
      Object.assign(response.result, {
        runtimeId: opts.fault === 'runtime' ? 'different' : 'runtime',
        capabilities:
          opts.capability === false || (refresh && opts.fault === 'capability') ? [] : [capability]
      })
    }
    if (refresh && method === 'orchestration.runCurrent' && opts.fault === 'generation') {
      Object.assign(response.result, { run: { id: target.run, consumer_generation: 2, legacy: 0 } })
    }
    if (refresh && method === 'orchestration.workerList' && opts.fault === 'history') {
      Object.assign(response.result, { page: { total: 1 } })
    }
    if (method === 'orchestration.harnessPulse') {
      const pulse = params as unknown as HarnessPulse
      pulses.push(structuredClone(pulse))
      if (pulses.length === 1) {
        if (opts.fault === 'early') {
          Object.assign(response.result, { refresh: true })
        } else {
          if (!opts.normalClock) {
            vi.advanceTimersByTime(600000)
          }
        }
      } else if (pulse.retryUntil) {
        if (opts.fault === 'expiry') {
          vi.advanceTimersByTime(120000)
        } else {
          Object.assign(response.result, { refresh: true })
          refresh = true
          if (opts.fault === 'command') {
            Object.assign(response.result, { command: 'start' })
          }
          if (opts.fault === 'late') {
            vi.advanceTimersByTime(120000)
          }
          if (opts.fault === 'task') {
            f.rows.push({
              id: 'task_other',
              run_id: target.run,
              status: 'ready',
              task_title: 'unrelated',
              spec: 'private',
              deps: '[]'
            })
          }
          if (opts.fault === 'checkpoint') {
            mkdirSync(checkpoint)
          }
          if (opts.fault === 'plan') {
            writeFileSync(file, '{}')
          }
        }
      } else if (opts.fault === 'lost') {
        vi.advanceTimersByTime(600000)
      } else if (opts.fault === 'repeated') {
        Object.assign(response.result, { refresh: true })
      } else if ((!opts.normalClock && pulses.length > 3) || opts.fault === 'stale') {
        Object.assign(response.result, { command: phase === 'ready' ? 'start' : 'resume' })
      }
    }
    return response
  })
  const context = { cwd: root, flags, client: f.client, json: true }
  const outcome = connectDesktop(context, plan, executionTarget(context, plan), execute).catch(
    (e: unknown) => e
  )
  return { pulses, execute, plan, outcome, f, rechecked: () => rechecked }
}

it.each(['ready', 'resumable'] as const)(
  'refreshes only the expired %s proposal with a new native decision',
  async (phase) => {
    const { pulses, execute, plan, outcome, rechecked } = scenario({ phase })
    await vi.advanceTimersByTimeAsync(5000)
    expect(await outcome).toMatchObject({ status: 'workers_succeeded' })
    const [initial, expired, renewed] = pulses
    expect(initial.approvalPlan).toBe(JSON.stringify(plan.manifest))
    expect(pulses.slice(1).every((p) => !('approvalPlan' in p))).toBe(true)
    expect(expired).toMatchObject({
      phase,
      seq: 2,
      waitUntil: initial.waitUntil,
      retryUntil: initial.waitUntil! + 120000
    })
    expect(renewed).toMatchObject({ phase, seq: 3, sessionId: initial.sessionId })
    expect(renewed.waitUntil).toBeGreaterThan(expired.waitUntil!)
    expect(renewed.retryUntil).toBeUndefined()
    expect(rechecked()).toBe(true)
    expect(execute.mock.calls.filter(([, mode]) => mode !== 'status')).toHaveLength(1)
    const text = stderr.mock.calls.flat().join(' ')
    expect(text).toContain('Automations')
    expect(text).toContain(target.run)
    expect(text).toContain('10:00')
    expect(text).toMatch(/terminal/i)
    expect(text).not.toContain(initial.sessionId)
  }
)

it.each(['ready', 'blocked'] as const)(
  'keeps the previous %s deadline without negotiated fresh approvals',
  async (phase) => {
    const { pulses, outcome } = scenario({ phase, capability: phase === 'blocked' })
    await vi.advanceTimersByTimeAsync(5000)
    expect(await outcome).toMatchObject({ data: { phase, timeoutMs: 600000 } })
    expect(pulses).toHaveLength(1)
    expect(pulses[0].retryUntil).toBeUndefined()
    if (phase === 'ready') {
      expect(pulses[0]).not.toHaveProperty('approvalPlan')
    }
  }
)

it.each([
  'early',
  'late',
  'runtime',
  'capability',
  'repeated',
  'lost',
  'expiry',
  'task',
  'checkpoint',
  'plan',
  'command',
  'digest',
  'next',
  'generation',
  'history',
  'stale'
] as const)('does not accept %s renewal or start work', async (fault) => {
  const { pulses, execute, outcome } = scenario({
    fault,
    phase: fault === 'digest' || fault === 'next' ? 'resumable' : 'ready'
  })
  await vi.advanceTimersByTimeAsync(6000)
  expect(await outcome).toBeInstanceOf(Error)
  expect(execute.mock.calls.every(([, mode]) => mode === 'status')).toBe(true)
  expect(pulses).toHaveLength(
    fault === 'runtime'
      ? 0
      : fault === 'early'
        ? 1
        : fault === 'lost' || fault === 'repeated' || fault === 'stale'
          ? 3
          : 2
  )
})

it('announces desktop approval immediately on stderr and keeps JSON output clean', async () => {
  const { pulses, outcome } = scenario({ normalClock: true, capability: false })
  await vi.advanceTimersByTimeAsync(1)
  expect(stderr).toHaveBeenCalledOnce()
  expect(stderr).toHaveBeenCalledWith(
    expect.stringMatching(/run_qa.*desktop start approval.*10:00.*Automations.*Harness.*Terminal/)
  )
  expect(console.log).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(601900)
  expect(await outcome).toMatchObject({
    message: expect.stringContaining('Automations'),
    data: { reason: 'desktop_approval_timeout' }
  })
  expect(pulses.every((p) => p.approvalPlan === undefined && p.retryUntil === undefined)).toBe(true)
  expect(stderr.mock.calls.length).toBeLessThanOrEqual(10)
  expect(console.log).not.toHaveBeenCalled()
})
