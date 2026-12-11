import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeStructuredOperation } from './session-native-structured-operation'
import { fixture as transportFixture } from './session-native-structured-transport-fixture'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const dispose of cleanup.splice(0).toReversed()) {
    dispose()
  }
})

function fixture(bindLaunchToConnection = false) {
  const db = new OrchestrationDb(':memory:')
  cleanup.push(() => db.close())
  const proof = {
    projectId: 'project',
    workspaceId: 'workspace',
    grantId: 'grant',
    ownershipEpoch: 'epoch',
    sessionId: 'session',
    expiresAt: 60_000,
    canonicalRoot: 'E:/isolated'
  }
  const document = {}
  let currentDocument = document,
    time = 1
  const recordEvidence = vi.fn()
  let authorized = true
  let transport!: ReturnType<typeof transportFixture>
  const c = createSessionNativeStructuredOperation({
    personal: true,
    confirmPrompt: async () => true,
    db,
    results: new SessionNativeAttemptResults(db),
    now: () => time,
    source: { current: () => (authorized ? proof : null), subscribe: () => () => {} },
    document: { current: () => currentDocument },
    enabled: () => true,
    recordEvidence,
    readLaunch: () => ({
      launch: { command: 'pinned', args: [], cwd: proof.canonicalRoot },
      current: () => !bindLaunchToConnection || !transport?.connection.closed,
      verifyEnvironment: async () => true,
      readChildEvidence: () => null,
      acceptsConnection: async () => true,
      readThreadConfig: () => ({})
    }),
    createTransport: (d) => {
      transport = transportFixture(d)
      return transport.owner
    }
  })
  cleanup.push(() => c.dispose())
  const rows = () => db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n
  return {
    c,
    db,
    rows,
    recordEvidence,
    transport: () => transport,
    changeGrant: () => {
      authorized = false
    },
    changeDocument: () => {
      currentDocument = {}
    },
    expire: () => {
      time = 60_000
    },
    revoke: () => {
      authorized = false
      c.revoke()
    },
    async submit(beforeStart?: (f: ReturnType<typeof transportFixture>) => void) {
      const ready = await c.prepare({
        projectId: 'project',
        workspaceId: 'workspace',
        prompt: 'Read project'
      })
      expect(ready.state).toBe('PREPARED')
      const pending = c.submit(ready.operationRef!)
      // submit yields for environment verification before constructing its owner.
      await Promise.resolve()
      beforeStart?.(transport)
      return { pending }
    },
    async observing() {
      const submission = await this.submit()
      await vi.waitFor(() => expect(c.read('project')?.state).toBe('OBSERVING'), { timeout: 500 })
      return submission
    }
  }
}

it.each(['current', 'grant', 'document', 'expired', 'revoked'])(
  'settles an already-exited real connection with %s authorization',
  async (authority) => {
    const f = fixture(true),
      { pending } = await f.observing(),
      t = f.transport()
    if (authority === 'grant') {
      f.changeGrant()
    }
    if (authority === 'document') {
      f.changeDocument()
    }
    if (authority === 'expired') {
      f.expire()
    }
    if (authority === 'revoked') {
      f.revoke()
    }
    Object.defineProperty(t.connection, 'closed', { value: true })
    t.openConnection.mock.calls[0][1]!.onExit?.(new Error('RAW_SECRET'))
    const state =
      authority === 'current' ? 'FAILED' : authority === 'expired' ? 'EXPIRED' : 'REVOKED'
    expect(await settled(pending)).toMatchObject({
      availability: 'NOT_PROVEN',
      state,
      reason:
        authority === 'current'
          ? 'STRUCTURED_PROVIDER_EXITED'
          : authority === 'revoked'
            ? 'REVOKED'
            : 'AUTHORIZATION_CHANGED'
    })
    expect(t.close).toHaveBeenCalledOnce()
    t.item()
    t.complete()
    expect(f.rows()).toBe(0)
    expect(f.db.db.prepare('SELECT status FROM tasks').all()).toEqual([{ status: 'failed' }])
    expect(JSON.stringify(f.recordEvidence.mock.calls)).not.toContain('RAW_SECRET')
  }
)

it('preserves an immutable result when an already-proven owner later reports exit', async () => {
  const f = fixture(true),
    { pending } = await f.observing(),
    t = f.transport()
  t.item()
  t.complete()
  const proven = await pending
  expect(proven.state).toBe('PROVEN')
  Object.defineProperty(t.connection, 'closed', { value: true })
  t.openConnection.mock.calls[0][1]!.onExit?.(new Error('late'))
  expect(f.rows()).toBe(1)
  expect(await f.c.submit(proven.operationRef!)).toMatchObject({ state: 'PROVEN' })
})
const providerError = (willRetry: unknown = false, extra: object = {}) => ({
  threadId: 'thread',
  turnId: 'turn',
  error: { message: 'RAW_SECRET credential config' },
  willRetry,
  ...extra
})
async function settled(pending: Promise<unknown>) {
  const done = vi.fn()
  void pending.then(done)
  await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 500, interval: 10 })
  return pending
}

it.each(['exit', 'frame'])(
  'settles observing Submit on provider %s before grant expiry',
  async (kind) => {
    const f = fixture(),
      { pending } = await f.observing(),
      t = f.transport()
    const handlers = t.openConnection.mock.calls[0][1]!
    if (kind === 'exit') {
      handlers.onExit?.(new Error('RAW_SECRET'))
    } else {
      handlers.onUnhandledFrame?.('bad', 'RAW_SECRET')
    }
    expect(await settled(pending)).toMatchObject({ availability: 'NOT_PROVEN', state: 'FAILED' })
    expect(f.db.db.prepare('SELECT status FROM tasks').all()).toEqual([{ status: 'failed' }])
    expect(t.close).toHaveBeenCalledOnce()
    expect(f.rows()).toBe(0)
    t.item()
    t.complete()
    expect(f.rows()).toBe(0)
    expect(JSON.stringify(f.recordEvidence.mock.calls)).not.toContain('RAW_SECRET')
  }
)

it.each([false, true])('handles nonretryable provider error with pre-bind=%s', async (early) => {
  const f = fixture()
  const { pending } = early
    ? await f.submit((t) => {
        t.request.mockImplementation(async (method) => {
          if (method === 'thread/start') {
            return { thread: { id: 'thread' } }
          }
          t.emit('error', providerError())
          return { turn: { id: 'turn' } }
        })
      })
    : await f.observing()
  const t = f.transport()
  if (!early) {
    t.emit('error', providerError())
  }
  expect(await settled(pending)).toMatchObject({
    availability: 'NOT_PROVEN',
    state: 'FAILED',
    reason: 'STRUCTURED_PROVIDER_ERROR'
  })
  expect(f.rows()).toBe(0)
  expect(t.close).toHaveBeenCalledOnce()
  t.emit('error', providerError())
  t.item()
  t.complete()
  expect(f.rows()).toBe(0)
  expect(f.recordEvidence.mock.calls.flat().filter((e) => e.kind === 'provider-error')).toEqual([
    expect.objectContaining({
      classification: 'nonretryable',
      willRetry: false,
      providerThreadId: 'thread',
      providerTurnId: 'turn',
      observedAt: expect.any(Number)
    })
  ])
  expect(JSON.stringify(f.recordEvidence.mock.calls)).not.toContain('RAW_SECRET')
})

it.each([false, true])(
  'waits for genuine success after retryable provider error pre-bind=%s',
  async (early) => {
    const f = fixture()
    const { pending } = await f.submit((t) => {
      if (early) {
        t.request.mockImplementation(async (method) => {
          if (method === 'thread/start') {
            return { thread: { id: 'thread' } }
          }
          t.emit('error', providerError(true))
          return { turn: { id: 'turn' } }
        })
      }
    })
    await vi.waitFor(() => expect(f.c.read('project')?.state).toBe('OBSERVING'), { timeout: 500 })
    const t = f.transport()
    if (!early) {
      t.emit('error', providerError(true))
    }
    expect(f.rows()).toBe(0)
    expect(t.close).not.toHaveBeenCalled()
    t.item()
    t.complete()
    expect(await settled(pending)).toMatchObject({ availability: 'PROVEN', state: 'PROVEN' })
    expect(f.rows()).toBe(1)
    t.emit('error', providerError())
    expect(f.rows()).toBe(1)
    expect(f.c.read('project')?.state).toBe('PROVEN')
    expect(JSON.stringify(f.recordEvidence.mock.calls)).not.toContain('RAW_SECRET')
  }
)

it.each([
  { threadId: 'foreign' },
  { turnId: 'foreign' },
  { turn: { id: 'foreign' } },
  { thread: { id: 'foreign' } },
  { threadId: undefined },
  { turnId: [] },
  { willRetry: 'false' },
  { willRetry: undefined },
  { error: null },
  { error: { message: 5 } },
  { error: { message: '' } },
  { error: { message: ' '.repeat(4) } }
])('fails closed on invalid or foreign error %j', async (extra) => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  t.emit('error', providerError(false, extra))
  expect(await settled(pending)).toMatchObject({ availability: 'NOT_PROVEN', state: 'FAILED' })
  t.item()
  t.complete()
  expect(f.rows()).toBe(0)
})

it('does not replace revocation with duplicate provider errors', async () => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  f.revoke()
  t.emit('error', providerError())
  t.emit('error', providerError())
  expect(await settled(pending)).toMatchObject({ state: 'REVOKED' })
  expect(t.close).toHaveBeenCalledOnce()
  expect(f.rows()).toBe(0)
  expect(f.recordEvidence.mock.calls.flat().some((e) => e.kind === 'provider-error')).toBe(false)
})

it.each([false, true])('quarantines provider failure when close throws=%s', async (throws) => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  if (throws) {
    t.close.mockRejectedValue(new Error('RAW_SECRET'))
  } else {
    t.close.mockResolvedValue(false)
  }
  t.emit('error', providerError())
  await settled(pending)
  await vi.waitFor(() => expect(f.c.read('project')?.state).toBe('QUARANTINED'), { timeout: 500 })
  expect(f.c.canAuthorize()).toBe(false)
  expect(t.owner.cleanupState()).toBe('unverifiable')
  expect(t.close).toHaveBeenCalledOnce()
  expect(f.rows()).toBe(0)
})

it('persists a genuine failed turn after a retryable provider error', async () => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  t.emit('error', providerError(true))
  t.emit('turn/completed', {
    threadId: 'thread',
    turn: { id: 'turn', status: 'failed', error: { message: 'genuine turn failure' } }
  })
  expect(await settled(pending)).toMatchObject({ state: 'PROVEN' })
  expect(f.db.db.prepare('SELECT status FROM tasks').all()).toEqual([{ status: 'failed' }])
  expect(f.rows()).toBe(1)
})

it('settles safely if provider error audit fails', async () => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  f.recordEvidence.mockImplementation((e) => {
    if (e.kind === 'provider-error') {
      throw new Error('RAW_SECRET')
    }
  })
  t.emit('error', providerError(true))
  expect(await settled(pending)).toMatchObject({ availability: 'NOT_PROVEN', state: 'FAILED' })
  expect(t.close).toHaveBeenCalledOnce()
  expect(f.rows()).toBe(0)
})

it.each([false, true])(
  'fences pending turn/start provider error when revoked=%s',
  async (revoke) => {
    const f = fixture()
    let release!: () => void
    const { pending } = await f.submit((t) => {
      t.request.mockImplementation(async (method) => {
        if (method === 'thread/start') {
          return { thread: { id: 'thread' } }
        }
        t.emit('error', providerError())
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return { turn: { id: 'turn' } }
      })
    })
    await vi.waitFor(() => expect(release).toBeTypeOf('function'), { timeout: 500 })
    expect(f.c.read('project')?.state).toBe('SUBMITTING')
    expect(f.rows()).toBe(0)
    expect(f.recordEvidence.mock.calls.flat().some((e) => e.kind === 'provider-error')).toBe(false)
    if (revoke) {
      f.revoke()
    }
    release()
    expect(await settled(pending)).toMatchObject({ state: revoke ? 'REVOKED' : 'FAILED' })
    expect(f.rows()).toBe(0)
    expect(f.transport().close).toHaveBeenCalledOnce()
  }
)

it.each(['events', 'bytes'])('bounds provider error %s before result authority', async (limit) => {
  const f = fixture(),
    { pending } = await f.observing(),
    t = f.transport()
  for (let i = 0; i < (limit === 'events' ? 129 : 1); i++) {
    t.emit(
      'error',
      providerError(true, limit === 'bytes' ? { error: { message: 'x'.repeat(65_536) } } : {})
    )
  }
  expect(await settled(pending)).toMatchObject({ state: 'FAILED', availability: 'NOT_PROVEN' })
  expect(f.rows()).toBe(0)
  expect(t.close).toHaveBeenCalledOnce()
  expect(
    f.recordEvidence.mock.calls.flat().filter((e) => e.kind === 'provider-error').length
  ).toBeLessThanOrEqual(128)
})
