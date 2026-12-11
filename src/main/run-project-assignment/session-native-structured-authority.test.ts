import { describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../codex/codex-app-server-connection'
import type { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeAttemptCompletion } from './session-native-attempt-completion'
import { fixture, identity, launch } from './session-native-structured-transport-fixture'

describe('structured owner authority and completion integration', () => {
  it.each(['exit', 'frame', 'error'])(
    'notifies its owner once after provider %s retirement starts',
    async (kind) => {
      const onInvalidated = vi.fn()
      const f = fixture({ onInvalidated })
      let closeCallsAtNotification: number | undefined
      onInvalidated.mockImplementation(() => {
        expect(f.owner.bind(identity)).toBeNull()
        closeCallsAtNotification = f.close.mock.calls.length
      })
      await f.owner.start()
      const handlers = f.openConnection.mock.calls[0][1]!
      if (kind === 'exit') {
        handlers.onExit?.(new Error('secret'))
      } else if (kind === 'frame') {
        handlers.onUnhandledFrame?.('invalid', 'secret')
      } else {
        f.emit('error', {
          threadId: 'thread',
          turnId: 'turn',
          error: { message: 'secret' },
          willRetry: false
        })
      }
      handlers.onExit?.(new Error('duplicate'))
      handlers.onUnhandledFrame?.('duplicate', 'secret')
      expect(onInvalidated).toHaveBeenCalledExactlyOnceWith(
        kind === 'exit'
          ? 'STRUCTURED_PROVIDER_EXITED'
          : kind === 'error'
            ? 'STRUCTURED_PROVIDER_ERROR'
            : 'STRUCTURED_TRANSPORT_INVALIDATED'
      )
      expect(closeCallsAtNotification).toBe(0)
      await f.owner.close()
      expect(f.close).toHaveBeenCalledOnce()
    }
  )

  it('closes the exact child even if its invalidation callback throws or reenters', async () => {
    const onInvalidated = vi.fn(),
      f = fixture({ onInvalidated })
    await f.owner.start()
    const handlers = f.openConnection.mock.calls[0][1]!
    onInvalidated.mockImplementation(() => {
      expect(f.owner.bind(identity)).toBeNull()
      handlers.onExit?.(new Error('duplicate'))
      throw new Error('callback failure')
    })
    expect(() => handlers.onExit?.(new Error('exit'))).toThrow('callback failure')
    expect(f.close).toHaveBeenCalledOnce()
    expect(await f.owner.close()).toBe(true)
    expect(onInvalidated).toHaveBeenCalledOnce()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it.each(['abort', 'close'])('does not notify failure for normal %s', async (kind) => {
    const onInvalidated = vi.fn(),
      f = fixture({ onInvalidated })
    await f.owner.start()
    if (kind === 'abort') {
      f.abort.abort()
    } else {
      await f.owner.close()
    }
    f.openConnection.mock.calls[0][1]!.onExit?.(new Error('late'))
    expect(onInvalidated).not.toHaveBeenCalled()
    await f.owner.close()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('uses the exact failed turn error when no assistant item exists', async () => {
    const f = fixture()
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    f.emit('turn/completed', {
      threadId: 'thread',
      turn: {
        id: 'turn',
        status: 'failed',
        error: { message: 'offline engine unavailable' }
      }
    })
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({
        terminalState: 'failed',
        result: 'offline engine unavailable'
      })
    )
    await f.owner.close()
  })

  it('invalidates returned subscriptions when currentness changes without a signal', async () => {
    const f = fixture()
    await f.owner.start()
    const binding = f.owner.bind(identity)!,
      listener = vi.fn()
    f.revoke()
    binding.subscribe(listener)
    f.item()
    f.complete()
    expect(listener).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  })

  it('reaps a child acquired after cancellation instead of losing late ownership', async () => {
    const f = fixture()
    let release!: (connection: CodexAppServerConnection) => void
    f.openConnection.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve
        })
    )
    const starting = f.owner.start()
    await Promise.resolve()
    f.abort.abort()
    release(f.connection)
    await expect(starting).rejects.toThrow()
    expect(await f.owner.close()).toBe(true)
    expect(f.close).toHaveBeenCalledOnce()
    expect(f.request).not.toHaveBeenCalled()
  })

  it.each(['exit', 'frame', 'request'])('revokes on provider %s', async (kind) => {
    const f = fixture()
    await f.owner.start()
    const handlers = f.openConnection.mock.calls[0][1]!
    if (kind === 'exit') {
      handlers.onExit?.(new Error('exit'))
    }
    if (kind === 'frame') {
      handlers.onUnhandledFrame?.('invalid-json', 'bad')
    }
    if (kind === 'request') {
      handlers.onServerRequest?.({ id: 1, method: 'approval', params: {} })
    }
    expect(f.owner.bind(identity)).toBeNull()
    expect(await f.owner.close()).toBe(true)
  })

  it('deduplicates identical items and terminal receipts', async () => {
    const f = fixture()
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    f.item()
    f.item()
    f.complete()
    f.complete()
    expect(listener).toHaveBeenCalledOnce()
    expect(f.owner.bind(identity)).not.toBeNull()
    await f.owner.close()
  })

  it('bounds repeated event floods before exposing a completion', async () => {
    const f = fixture()
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    for (let i = 0; i < 129; i++) {
      f.started()
    }
    f.item()
    f.complete()
    expect(listener).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  })

  it.each(['missing', 'false', 'revoked'])('denies %s child attestation', async (kind) => {
    const f = fixture({
      acceptsConnection:
        kind === 'missing'
          ? undefined
          : async () => {
              if (kind === 'revoked') {
                f.revoke()
              }
              return kind !== 'false'
            }
    })
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.request).not.toHaveBeenCalled()
    if (kind === 'missing') {
      expect(f.openConnection).not.toHaveBeenCalled()
    }
    expect(f.owner.bind(identity)).toBeNull()
  })

  it('captures identity and launch before caller mutation', async () => {
    const ownIdentity = { ...identity },
      ownLaunch = { ...launch, args: ['app-server'], env: { PIN: 'owned' } }
    const f = fixture({ identity: ownIdentity, launch: ownLaunch })
    ownIdentity.requestId = 'forged'
    ownLaunch.args[0] = 'login'
    ownLaunch.env.PIN = 'changed'
    await f.owner.start()
    expect(f.openConnection.mock.calls[0][0]).toMatchObject({
      args: ['app-server'],
      env: { PIN: 'owned' }
    })
    expect(f.owner.bind(identity)).not.toBeNull()
    await f.owner.close()
  })

  it('refuses malformed identity and a source clock rollback', async () => {
    const invalid = fixture({ identity: { ...identity, generation: -1 } })
    await expect(invalid.owner.start()).rejects.toThrow()
    expect(invalid.openConnection).not.toHaveBeenCalled()
    let time = 100
    const f = fixture({ now: () => time })
    await f.owner.start()
    time = 99
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  })

  it('replays early actual turn evidence through the existing snapshot writer', async () => {
    const f = fixture()
    f.request.mockImplementation(async (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread' } }
      }
      f.started()
      f.item()
      f.complete()
      return { turn: { id: 'turn' } }
    })
    await f.owner.start()
    const write = vi.fn((_snapshot, current: () => boolean) => current())
    const tracking = createSessionNativeAttemptCompletion({
      store: { write } as unknown as SessionNativeAttemptResults,
      source: f.owner,
      now: () => 101,
      changed: vi.fn()
    })
    const stop = tracking.track(identity, () => true)
    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({
        ...identity,
        providerThreadId: 'thread',
        providerTurnId: 'turn',
        result: 'OK',
        receivedAt: 101,
        resultSha256: expect.stringMatching(/^[a-f0-9]{64}$/)
      }),
      expect.any(Function)
    )
    stop()
    await f.owner.close()
  })
})
