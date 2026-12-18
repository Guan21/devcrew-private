import { expect, it, vi } from 'vitest'
import { fixture, identity } from './session-native-structured-transport-fixture'

const terminal = (status: unknown = 'completed') => ({
  threadId: 'thread',
  turn: { id: 'turn', status }
})

it.each(['completed', 'failed', 'interrupted'])(
  'audits a genuine owned %s notification after abort without emitting completion',
  async (status) => {
    const audit = vi.fn()
    const f = fixture({ recordRetiredTerminalEvidence: audit })
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    f.abort.abort()
    f.emit('turn/completed', terminal(status))
    f.emit('turn/completed', terminal(status))
    expect(audit).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        identity,
        childPid: 42,
        providerThreadId: 'thread',
        providerTurnId: 'turn',
        method: 'turn/completed',
        providerTerminalStatus: status,
        acceptedForResult: false,
        observedAt: expect.any(String),
        observedMonotonicAt: expect.any(Number)
      })
    )
    expect(Number.isFinite(Date.parse(audit.mock.calls[0][0].observedAt))).toBe(true)
    expect(audit.mock.calls[0][0].observedMonotonicAt).toBeGreaterThanOrEqual(0)
    expect(listener).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  }
)

it('ignores wrong, conflicting, unnamed and nonterminal late frames before accepting one matching terminal', async () => {
  const audit = vi.fn()
  const f = fixture({ recordRetiredTerminalEvidence: audit })
  await f.owner.start()
  f.abort.abort()
  for (const value of [
    { ...terminal(), threadId: 'other' },
    { threadId: 'thread', turn: { id: 'other', status: 'completed' } },
    { ...terminal(), thread: { id: 'other' } },
    { ...terminal(), turnId: 'other' },
    { threadId: 'thread', turn: { status: 'completed' } },
    terminal('running'),
    terminal(['completed'])
  ]) {
    f.emit('turn/completed', value)
  }
  f.emit('item/completed', terminal())
  expect(audit).not.toHaveBeenCalled()
  f.emit('turn/completed', terminal())
  expect(audit).toHaveBeenCalledOnce()
  await f.owner.close()
})

it('does not mint an audit binding when turn/start never named a turn', async () => {
  const audit = vi.fn()
  const f = fixture({ recordRetiredTerminalEvidence: audit })
  f.request.mockImplementation(async (method) =>
    method === 'thread/start' ? { thread: { id: 'thread' } } : {}
  )
  await expect(f.owner.start()).rejects.toThrow('STRUCTURED_TURN_RESPONSE_UNNAMED')
  f.emit('turn/completed', terminal())
  expect(audit).not.toHaveBeenCalled()
})

it('keeps callback failures retired and once-only without crossing a later operation', async () => {
  const audit = vi.fn(() => {
    throw new Error('audit disk unavailable')
  })
  const f = fixture({ recordRetiredTerminalEvidence: audit })
  await f.owner.start()
  f.abort.abort()
  const nextIdentity = { ...identity, attemptId: 'next-attempt', requestId: 'next-request' }
  const next = fixture({ identity: nextIdentity })
  await next.owner.start()
  const nextListener = vi.fn()
  next.owner.bind(nextIdentity)!.subscribe(nextListener)
  expect(() => f.emit('turn/completed', terminal())).not.toThrow()
  f.emit('turn/completed', terminal())
  expect(audit).toHaveBeenCalledOnce()
  expect(f.owner.bind(identity)).toBeNull()
  expect(nextListener).not.toHaveBeenCalled()
  expect(next.owner.bind(nextIdentity)).not.toBeNull()
  await f.owner.close()
  await next.owner.close()
})
