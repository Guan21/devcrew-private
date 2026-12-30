import { createHash, randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import type { HarnessPulse } from '../../shared/harness/control'
import { HarnessControl } from './control'

const approvalPlan = JSON.stringify({
  version: 1,
  name: 'Order QA',
  goal: 'Fix empty lists',
  tasks: [
    { id: 'make', role: 'implement', agent: 'codex', spec: 'Build', dependsOn: [] },
    { id: 'review', role: 'review', agent: 'codex', spec: 'Check', dependsOn: ['make'] }
  ],
  limits: { maxStarts: 1, maxMinutes: 10 }
})

function setup(phase: 'ready' | 'resumable' = 'ready') {
  vi.useFakeTimers()
  const hub = new HarnessControl()
  const target = {
    run: 'run_example',
    worktree: 'identity:wt2:local:tree',
    digest: createHash('sha256').update(approvalPlan).digest('hex'),
    maxParallel: 1
  }
  const waitUntil = Date.now() + 1000
  const retryUntil = waitUntil + 120_000
  const sessionId = randomUUID()
  const pulse = (
    seq: number,
    patch: Partial<HarnessPulse> = {},
    runtimeId = 'runtime',
    attentionSessionId?: string
  ) =>
    hub.pulse(
      {
        protocol: 1,
        from: 'term_example',
        generation: 1,
        seq,
        sessionId,
        target,
        phase,
        executionDigest: 'b'.repeat(64),
        maxStarts: 1,
        maxMinutes: 10,
        waitUntil,
        next: phase === 'ready' ? 'make' : 'review',
        ...(phase === 'resumable' && { resumeDigest: 'c'.repeat(64) }),
        ...(seq === 1 && { approvalPlan }),
        tasks: [],
        ...patch
      },
      'authority',
      undefined,
      { runtimeId, attentionSessionId }
    )
  const request = () => ({ sessionId, target, revision: hub.pending()[0].view.revision })
  return { hub, pulse, request, target, waitUntil, retryUntil }
}
afterEach(() => vi.useRealTimers())

const running = {
  id: 'make',
  taskId: 'task_implement',
  state: 'running' as const,
  dispatchId: 'ctx_implement'
}
const queued = { id: 'review', taskId: 'task_review', state: 'queued' as const }
const blocked = {
  phase: 'blocked',
  next: undefined,
  pauseReason: 'human_input',
  attention: 'approval',
  attentionTaskId: running.taskId,
  tasks: [running, queued]
} satisfies Partial<HarnessPulse>

it.each(['approval', 'input'] as const)(
  'shows a current host-confirmed Worker %s without granting any control',
  (attention) => {
    const { hub, pulse, target, request, retryUntil, waitUntil } = setup()
    pulse(1)
    const listener = vi.fn()
    hub.onPendingChange(listener)
    const status = { ...blocked, attention }
    const heartbeat = (seq: number) => pulse(seq, status, 'runtime', 'worker-session')
    expect(heartbeat(2).command).toBe('wait')
    expect(hub.pending()).toEqual([{ view: hub.snapshot(target), manifest: approvalPlan }])
    const notice = hub.pending()[0]
    expect(notice.view).toMatchObject({
      phase: 'blocked',
      attention,
      attentionSessionId: 'worker-session',
      queued: null,
      waitUntil
    })
    const retry = request()
    for (const type of ['start', 'resume', 'pause'] as const) {
      expect(hub.queue({ ...retry, type }, () => true)).toBeNull()
    }
    expect(hub.requestRetry(retry, () => true)).toBe(false)
    expect(heartbeat(3)).toEqual({ sessionId: retry.sessionId, seq: 3, command: 'wait' })
    expect(listener).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(hub.pending()).toEqual([])
    expect(hub.requestRetry(retry, () => true)).toBe(false)
    expect(() => pulse(4, { ...status, retryUntil }, 'runtime', 'worker-session')).toThrow()
    expect(() =>
      pulse(4, { ...status, waitUntil: waitUntil + 60_000 }, 'runtime', 'worker-session')
    ).toThrow()
  }
)

it('withdraws the Worker notice when pending input loses host confirmation or the heartbeat goes stale', () => {
  const { hub, pulse } = setup()
  const status = { ...blocked, waitUntil: Date.now() + 600_000 }
  pulse(1, status, 'runtime', 'worker-session')
  expect(hub.pending()).toHaveLength(1)
  pulse(2, status)
  expect(hub.pending()).toEqual([])
  pulse(3, status, 'runtime', 'worker-session')
  expect(hub.pending()).toHaveLength(1)
  vi.advanceTimersByTime(12_000)
  expect(hub.pending()).toEqual([])
})

it('hides unbound, stale or inconsistent Worker notices', () => {
  const patches: Partial<HarnessPulse>[] = [
    { approvalPlan: undefined },
    { attention: undefined },
    { attention: 'guidance' },
    { attention: 'human_input' },
    { attentionTaskId: 'task_other' },
    { attentionTaskId: undefined },
    { next: 'review' },
    { waitUntil: undefined },
    { waitUntil: 1 },
    { waitUntil: Date.now() + 3_600_000 },
    { tasks: [{ ...running, state: 'succeeded' }] },
    { tasks: [{ ...running, dispatchId: undefined }] },
    { tasks: [{ ...running, id: 'unknown' }] },
    { tasks: [{ ...running, dispatchId: 'invalid' }] },
    { tasks: [running, { ...queued, id: running.id }] },
    { tasks: [running, { ...queued, taskId: running.taskId }] },
    { tasks: [running, { ...queued, state: 'succeeded', dispatchId: running.dispatchId }] },
    { tasks: [running, { ...queued, state: 'running', dispatchId: 'ctx_review' }] },
    { tasks: [running, { ...queued, state: 'unverifiable' }] }
  ]
  for (const patch of patches) {
    const { hub, pulse } = setup()
    pulse(1, { ...blocked, ...patch }, 'runtime', 'worker-session')
    expect(hub.pending(), JSON.stringify(patch)).toEqual([])
  }
  for (const [runtime, session] of [
    ['', 'worker-session'],
    ['runtime', ' '],
    ['runtime', '']
  ]) {
    const { hub, pulse } = setup()
    pulse(1, blocked, runtime, session)
    expect(hub.pending()).toEqual([])
  }
})

it('discovers local canonical proposals, keeping plan transfer and heartbeats out of revisions', () => {
  const { hub, pulse, target, request } = setup()
  const listener = vi.fn()
  const unsubscribe = hub.onPendingChange(listener)
  pulse(1)
  const initial = request()
  expect(hub.pending()).toEqual([{ view: hub.snapshot(target), manifest: approvalPlan }])
  const view = hub.pending()[0].view
  expect(JSON.stringify(view)).not.toMatch(
    /approvalPlan|resumeDigest|term_example|authority|generation/
  )
  view.target.maxParallel = 3
  pulse(2)
  expect(request()).toEqual(initial)
  expect(listener).toHaveBeenCalledTimes(1)
  expect(hub.queue({ ...initial, type: 'start' }, () => true)?.queued).toBe('start')
  expect(hub.pending()).toEqual([])
  expect(listener).toHaveBeenCalledTimes(2)
  expect(pulse(3).command).toBe('start')
  expect(hub.pending()).toEqual([])
  unsubscribe()
  const count = listener.mock.calls.length
  hub.revoke()
  expect(listener).toHaveBeenCalledTimes(count)
})

it('rejects plan replacement, malformed and noncanonical manifests, digest and limits drift', () => {
  const { pulse, hub } = setup()
  for (const patch of [
    { approvalPlan: '{}' },
    { approvalPlan: `${approvalPlan} ` },
    { approvalPlan: approvalPlan.replace('Build', 'Other') },
    { approvalPlan: ' '.repeat(65537) },
    { maxStarts: 2 }
  ]) {
    expect(() => pulse(1, patch)).toThrow()
  }
  expect(hub.pending()).toEqual([])
  pulse(1)
  expect(() => pulse(2, { approvalPlan })).toThrow()
  expect(() => pulse(2, {}, 'other')).toThrow()
  vi.advanceTimersByTime(12_001)
  expect(hub.pending()).toEqual([])
})

it('omits legacy pulses and proposals without runtime confirmation', () => {
  const a = setup()
  a.pulse(1, { approvalPlan: undefined })
  expect(a.hub.pending()).toEqual([])
  const b = setup()
  b.pulse(1, {}, '')
  expect(b.hub.pending()).toEqual([])
})

it.each(['ready', 'resumable'] as const)(
  'renews expired %s only once and never delivers old approval',
  (phase) => {
    const { hub, pulse, target, retryUntil, request } = setup(phase)
    pulse(1)
    const original = request()
    const type = phase === 'ready' ? ('start' as const) : ('resume' as const)
    expect(hub.requestRetry(original, () => true)).toBe(false)
    hub.queue({ ...original, type }, () => true)
    vi.advanceTimersByTime(1000)
    expect(hub.pending()).toEqual([])
    expect(pulse(2, { retryUntil })).toMatchObject({ command: 'wait' })
    const retry = request()
    expect(hub.pending()[0].retryUntil).toBe(retryUntil)
    expect(hub.snapshot(target)).toBeNull()
    expect(hub.queue({ ...retry, type }, () => true)).toBeNull()
    pulse(3, { retryUntil })
    expect(request()).toEqual(retry)
    expect(hub.requestRetry(original, () => true)).toBe(false)
    expect(hub.requestRetry(retry, () => true)).toBe(true)
    expect(hub.requestRetry(retry, () => true)).toBe(false)
    expect(hub.pending()).toEqual([])
    expect(pulse(4, { retryUntil })).toMatchObject({ command: 'wait', refresh: true })
    expect(hub.snapshot(target)).toBeNull()
    expect(hub.pending()).toEqual([])
    const waitUntil = Date.now() + 600_000
    expect(pulse(5, { waitUntil }).command).toBe('wait')
    expect(hub.queue({ ...original, type }, () => true)).toBeNull()
    expect(hub.queue({ ...request(), type }, () => true)?.queued).toBe(type)
    expect(pulse(6, { waitUntil }).command).toBe(type)
    vi.advanceTimersByTime(600_000)
    expect(() => pulse(7, { waitUntil, retryUntil: waitUntil + 120_000 })).toThrow()
  }
)

it('never refreshes stale, invalidated, or revoked retries', () => {
  for (const cause of ['stale', 'revoked', 'invalid', 'expired']) {
    const { hub, pulse, retryUntil, request } = setup()
    pulse(1)
    vi.advanceTimersByTime(1001)
    pulse(2, { retryUntil })
    let valid = true
    expect(hub.requestRetry(request(), () => valid)).toBe(true)
    if (cause === 'revoked') {
      hub.revoke()
    }
    if (cause === 'invalid') {
      valid = false
    }
    if (cause === 'stale') {
      vi.advanceTimersByTime(12001)
    }
    if (cause === 'expired') {
      vi.advanceTimersByTime(120000)
    }
    if (cause === 'stale' || cause === 'expired') {
      expect(() => pulse(3, { retryUntil })).toThrow()
    } else {
      expect(pulse(3, { retryUntil })).not.toHaveProperty('refresh')
    }
  }
})

it('rejects premature or excessive grace, semantic drift and unsolicited renewal', () => {
  const { pulse, retryUntil } = setup('resumable')
  pulse(1)
  expect(() => pulse(2, { retryUntil })).toThrow()
  vi.advanceTimersByTime(1001)
  for (const patch of [
    { retryUntil: retryUntil + 1 },
    { retryUntil, next: 'other' },
    { retryUntil, resumeDigest: 'd'.repeat(64) },
    { waitUntil: Date.now() + 600_000 },
    { retryUntil, sessionId: randomUUID(), approvalPlan }
  ]) {
    expect(() => pulse(2, patch)).toThrow()
  }
  pulse(2, { retryUntil })
  expect(() => pulse(3, { waitUntil: Date.now() + 600_000 })).toThrow()
})
