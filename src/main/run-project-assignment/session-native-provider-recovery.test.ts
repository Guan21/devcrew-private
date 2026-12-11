import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeStructuredOperation } from './session-native-structured-operation'
import { fixture, identity } from './session-native-structured-transport-fixture'

const disposals: (() => void)[] = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  for (const dispose of disposals.splice(0).toReversed()) {
    dispose()
  }
  vi.useRealTimers()
})
const retry = (f: ReturnType<typeof fixture>) =>
  f.emit('error', {
    threadId: 'thread',
    turnId: 'turn',
    error: { message: 'secret provider detail' },
    willRetry: true
  })
async function transport() {
  const onInvalidated = vi.fn(),
    f = fixture({ onInvalidated })
  disposals.push(() => {
    void f.owner.close()
  })
  await f.owner.start()
  // The existing turn-ID fallback timer is unrelated to provider recovery.
  await vi.advanceTimersByTimeAsync(10_000)
  return { ...f, onInvalidated }
}

it('ends recovery 30 seconds after the first matching retryable error', async () => {
  const f = await transport()
  retry(f)
  await vi.advanceTimersByTimeAsync(29_999)
  expect(f.owner.bind(identity)).not.toBeNull()
  expect(f.close).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(f.onInvalidated).toHaveBeenCalledExactlyOnceWith('STRUCTURED_PROVIDER_RECOVERY_TIMEOUT')
  expect(f.close).toHaveBeenCalledOnce()
  expect(f.owner.bind(identity)).toBeNull()
  f.item()
  f.complete()
  retry(f)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.onInvalidated).toHaveBeenCalledOnce()
  expect(f.close).toHaveBeenCalledOnce()
})

it('does not extend the recovery interval on further retryable errors', async () => {
  const f = await transport()
  retry(f)
  await vi.advanceTimersByTimeAsync(15_000)
  retry(f)
  await vi.advanceTimersByTimeAsync(14_999)
  retry(f)
  await vi.advanceTimersByTimeAsync(1)
  expect(f.onInvalidated).toHaveBeenCalledExactlyOnceWith('STRUCTURED_PROVIDER_RECOVERY_TIMEOUT')
  expect(f.close).toHaveBeenCalledOnce()
})

it.each(['completed', 'failed'])(
  'clears recovery after genuine %s terminal before the deadline',
  async (status) => {
    const f = await transport(),
      listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    retry(f)
    expect(vi.getTimerCount()).toBe(1)
    await vi.advanceTimersByTimeAsync(29_999)
    f.item()
    f.complete(status)
    expect(listener).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    retry(f)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(f.onInvalidated).not.toHaveBeenCalled()
    expect(f.close).not.toHaveBeenCalled()
  }
)

it.each(['abort', 'close'])(
  'clears recovery on %s without affecting a later owner',
  async (action) => {
    const old = await transport()
    retry(old)
    expect(vi.getTimerCount()).toBe(1)
    if (action === 'abort') {
      old.abort.abort()
    } else {
      await old.owner.close()
    }
    expect(vi.getTimerCount()).toBe(0)
    const next = await transport()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(old.onInvalidated).not.toHaveBeenCalled()
    expect(next.onInvalidated).not.toHaveBeenCalled()
    next.item()
    next.complete()
    expect(next.owner.bind(identity)).not.toBeNull()
  }
)

it('does not add a silence timeout to a turn without provider errors', async () => {
  const f = await transport()
  expect(vi.getTimerCount()).toBe(0)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(f.onInvalidated).not.toHaveBeenCalled()
  expect(f.close).not.toHaveBeenCalled()
  f.item()
  f.complete()
  expect(f.owner.bind(identity)).not.toBeNull()
})

it('checks current authority at recovery expiry without reporting provider death', async () => {
  const f = await transport()
  retry(f)
  f.revoke()
  await vi.advanceTimersByTimeAsync(30_000)
  expect(f.onInvalidated).toHaveBeenCalledExactlyOnceWith('STRUCTURED_TRANSPORT_INVALIDATED')
  expect(f.close).toHaveBeenCalledOnce()
})

it.each(['terminal-first', 'timeout-first'])('fences terminal/deadline race: %s', async (order) => {
  const f = await transport(),
    listener = vi.fn()
  f.owner.bind(identity)!.subscribe(listener)
  if (order === 'terminal-first') {
    setTimeout(() => {
      f.item()
      f.complete()
    }, 30_000)
  }
  retry(f)
  if (order === 'timeout-first') {
    setTimeout(() => {
      f.item()
      f.complete()
    }, 30_000)
  }
  await vi.advanceTimersByTimeAsync(30_000)
  expect(listener).toHaveBeenCalledTimes(order === 'terminal-first' ? 1 : 0)
  expect(f.onInvalidated).toHaveBeenCalledTimes(order === 'timeout-first' ? 1 : 0)
  expect(f.close).toHaveBeenCalledTimes(order === 'timeout-first' ? 1 : 0)
})

it('buffers pre-bind retryable errors and starts recovery only for the named turn', async () => {
  const onInvalidated = vi.fn(),
    early = fixture({ onInvalidated })
  disposals.push(() => {
    void early.owner.close()
  })
  early.request.mockImplementation(async (method) => {
    if (method === 'thread/start') {
      return { thread: { id: 'thread' } }
    }
    const timers = vi.getTimerCount()
    retry(early)
    expect(vi.getTimerCount()).toBe(timers)
    return { turn: { id: 'turn' } }
  })
  await early.owner.start()
  await vi.advanceTimersByTimeAsync(10_000)
  expect(vi.getTimerCount()).toBe(1)
  await vi.advanceTimersByTimeAsync(20_000)
  expect(onInvalidated).toHaveBeenCalledExactlyOnceWith('STRUCTURED_PROVIDER_RECOVERY_TIMEOUT')
})

it.each([
  ['nonretryable', true],
  ['recovery-timeout', true],
  ['nonretryable', false],
  ['recovery-timeout', false]
] as const)(
  'settles Main %s before cleanup changes launch authority, verified cleanup=%s',
  async (kind, verified) => {
    const db = new OrchestrationDb(':memory:')
    disposals.push(() => db.close())
    const proof = {
      projectId: 'p',
      workspaceId: 'w',
      grantId: 'g',
      ownershipEpoch: 'e',
      sessionId: 's',
      expiresAt: 60_000,
      canonicalRoot: 'E:/isolated'
    }
    const document = {}
    const recordEvidence = vi.fn()
    let connectionClosed = false
    let owned!: ReturnType<typeof fixture>
    const c = createSessionNativeStructuredOperation({
      personal: true,
      confirmPrompt: async () => true,
      db,
      results: new SessionNativeAttemptResults(db),
      now: () => 1,
      source: { current: () => proof, subscribe: () => () => {} },
      document: { current: () => document },
      enabled: () => true,
      recordEvidence,
      readLaunch: () => ({
        launch: { command: 'pinned', args: [], cwd: proof.canonicalRoot },
        current: () => !owned?.connection.closed,
        verifyEnvironment: async () => true,
        readChildEvidence: () => null,
        acceptsConnection: async () => true,
        readThreadConfig: () => ({})
      }),
      createTransport: (d) => {
        owned = fixture(d)
        Object.defineProperty(owned.connection, 'closed', { get: () => connectionClosed })
        owned.close.mockImplementation(async () => {
          connectionClosed = true
          return verified
        })
        return owned.owner
      }
    })
    disposals.push(() => c.dispose())
    const ready = await c.prepare({ projectId: 'p', workspaceId: 'w', prompt: 'Read project' })
    const pending = c.submit(ready.operationRef!),
      settled = vi.fn()
    void pending.then(settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(c.read('p')?.state).toBe('OBSERVING')
    if (kind === 'recovery-timeout') {
      retry(owned)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(settled).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
    } else {
      owned.emit('error', {
        threadId: 'thread',
        turnId: 'turn',
        error: { message: 'secret' },
        willRetry: false
      })
      await vi.advanceTimersByTimeAsync(0)
    }
    const reason =
      kind === 'recovery-timeout'
        ? 'STRUCTURED_PROVIDER_RECOVERY_TIMEOUT'
        : 'STRUCTURED_PROVIDER_ERROR'
    expect(settled).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        availability: 'NOT_PROVEN',
        state: 'FAILED',
        reason
      })
    )
    expect(recordEvidence).toHaveBeenCalledWith(
      expect.objectContaining({ state: 'FAILED', reason })
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(c.read('p')).toMatchObject({
      state: verified ? 'FAILED' : 'QUARANTINED',
      reason: verified ? reason : 'CHILD_EXIT_UNVERIFIABLE'
    })
    expect(c.canAuthorize()).toBe(verified)
    expect(db.db.prepare('SELECT status FROM tasks').all()).toEqual([{ status: 'failed' }])
    expect(owned.close).toHaveBeenCalledOnce()
    owned.item()
    owned.complete()
    expect(db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(0)
  }
)
