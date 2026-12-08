import { describe, expect, it, vi } from 'vitest'
import { fixture, identity } from './session-native-structured-transport-fixture'

describe('isolated Main structured turn owner', () => {
  it('preserves SDK effort defaults required by the measured offline tool loop', async () => {
    const f = fixture()
    await f.owner.start()
    expect(f.request.mock.calls[0][1]).not.toHaveProperty('effort')
    expect(f.request.mock.calls[1][1]).toMatchObject({
      threadId: 'thread',
      clientUserMessageId: 'request'
    })
    expect(f.request.mock.calls[1][1]).not.toHaveProperty('effort')
    await f.owner.close()
  })

  it('is inert until started and binds only its actual response-named thread and turn', async () => {
    const f = fixture()
    expect(f.openConnection).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.start()
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['thread/start', 'turn/start'])
    expect(f.owner.bind(identity)).toMatchObject({
      provider: 'codex',
      providerSessionId: 'thread',
      providerThreadId: 'thread',
      providerTurnId: 'turn'
    })
    expect(f.request.mock.calls[1][1]).toMatchObject({
      threadId: 'thread',
      clientUserMessageId: 'request'
    })
    await f.owner.close()
  })

  it('buffers a genuine early completion until turn/start has named the turn', async () => {
    const f = fixture()
    f.request.mockImplementation(async (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread' } }
      }
      f.started()
      f.item()
      f.complete()
      expect(f.owner.bind(identity)).toBeNull()
      return { turn: { id: 'turn' } }
    })
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    expect(listener).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        ...identity,
        result: 'OK',
        terminalState: 'succeeded',
        source: 'main-owned-provider'
      })
    )
    await f.owner.close()
  })

  it('emits completion from exact completed message items and explicit failed status', async () => {
    const f = fixture()
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    f.item('failure')
    f.complete('failed')
    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'failure', terminalState: 'failed' })
    )
    await f.owner.close()
  })

  it('freezes caller identity and rejects every different binding field', async () => {
    const f = fixture()
    await f.owner.start()
    for (const key of Object.keys(identity)) {
      expect(f.owner.bind({ ...identity, [key]: key === 'generation' ? 2 : 'other' })).toBeNull()
    }
    await f.owner.close()
  })

  it('consumes start before awaits and forbids concurrent or later resend', async () => {
    const f = fixture()
    const first = f.owner.start()
    await expect(f.owner.start()).rejects.toThrow()
    await first
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.request.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1)
    await f.owner.close()
  })

  it('does not spawn under missing authorization or an aborted signal', async () => {
    for (const aborted of [true, false]) {
      const f = fixture()
      if (aborted) {
        f.abort.abort()
      } else {
        f.revoke()
      }
      await expect(f.owner.start()).rejects.toThrow()
      expect(f.openConnection).not.toHaveBeenCalled()
    }
  })

  it('rechecks after connection acquisition and closes that exact child', async () => {
    const f = fixture()
    f.openConnection.mockImplementation(async () => {
      f.revoke()
      return f.connection
    })
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.request).not.toHaveBeenCalled()
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('rechecks after thread/start before writing turn/start', async () => {
    const f = fixture()
    f.request.mockImplementation(async () => {
      f.revoke()
      return { thread: { id: 'thread' } }
    })
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.request.mock.calls.map(([method]) => method)).toEqual(['thread/start'])
    expect(f.close).toHaveBeenCalledOnce()
  })

  it('rejects an unnamed turn/start reply even if a later start notification names one', async () => {
    const f = fixture()
    f.request.mockImplementation(async (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread' } }
      }
      f.started()
      return {}
    })
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.owner.bind(identity)).toBeNull()
  })

  it.each([
    'wrong-thread',
    'wrong-turn',
    'conflicting-start',
    'missing-status',
    'interrupted',
    'missing-item',
    'oversize',
    'root-thread-conflict',
    'root-turn-conflict'
  ])('refuses %s evidence rather than publishing a completion', async (scenario) => {
    const f = fixture()
    await f.owner.start()
    const listener = vi.fn()
    f.owner.bind(identity)!.subscribe(listener)
    if (scenario === 'root-thread-conflict') {
      f.emit('turn/started', { threadId: 'other', thread: { id: 'thread' }, turn: { id: 'turn' } })
    }
    if (scenario === 'root-turn-conflict') {
      f.emit('turn/started', { threadId: 'thread', turnId: 'other', turn: { id: 'turn' } })
    }
    if (scenario === 'wrong-thread') {
      f.started('turn', 'foreign')
    }
    if (scenario === 'wrong-turn') {
      f.item('bad', 'foreign')
    }
    if (scenario === 'conflicting-start') {
      f.started('other')
    }
    if (scenario === 'missing-status') {
      f.emit('turn/completed', { threadId: 'thread', turn: { id: 'turn' } })
    }
    if (scenario === 'interrupted') {
      f.complete('interrupted')
    }
    if (scenario === 'oversize') {
      f.item('x'.repeat(16_385))
    }
    if (scenario !== 'missing-item') {
      f.item()
    }
    f.complete()
    expect(listener).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  })

  it('rejects conflicting early terminal events before any subscriber can observe them', async () => {
    const f = fixture()
    f.request.mockImplementation(async (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread' } }
      }
      f.item()
      f.complete()
      f.complete('failed')
      return { turn: { id: 'turn' } }
    })
    await expect(f.owner.start()).rejects.toThrow()
    expect(f.owner.bind(identity)).toBeNull()
  })

  it('revokes a previously returned binding synchronously on abort', async () => {
    const f = fixture()
    await f.owner.start()
    const binding = f.owner.bind(identity)!
    const listener = vi.fn()
    binding.subscribe(listener)
    f.abort.abort()
    f.item()
    f.complete()
    binding.subscribe(listener)
    expect(listener).not.toHaveBeenCalled()
    expect(f.owner.bind(identity)).toBeNull()
    await f.owner.close()
  })

  it('retains false or rejected child cleanup as unverifiable', async () => {
    for (const throws of [true, false]) {
      const f = fixture()
      await f.owner.start()
      if (throws) {
        f.close.mockRejectedValue(new Error('unknown'))
      } else {
        f.close.mockResolvedValue(false)
      }
      expect(await f.owner.close()).toBe(false)
      expect(f.owner.cleanupState()).toBe('unverifiable')
      expect(f.owner.bind(identity)).toBeNull()
    }
  })

  it('rejects transport uncertainty without inventing a turn or retrying', async () => {
    const f = fixture()
    f.request.mockImplementation(async (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread' } }
      }
      throw new Error('request timed out after write')
    })
    await expect(f.owner.start()).rejects.toThrow('timed out')
    expect(f.owner.bind(identity)).toBeNull()
    expect(f.request.mock.calls.filter(([method]) => method === 'turn/start')).toHaveLength(1)
  })
})

it('uses the Personal prompt in a read-only ephemeral thread without QA tools', async () => {
  const f = fixture({
    personal: true,
    prompt: 'Explain the project',
    readThreadConfig: () => ({ 'mcp_servers.example.enabled': false })
  })
  await f.owner.start()
  expect(f.request.mock.calls[0][1]).toMatchObject({
    ephemeral: true,
    approvalPolicy: 'never',
    sandbox: 'read-only'
  })
  expect(f.request.mock.calls[0][1]).not.toHaveProperty('dynamicTools')
  expect(f.request.mock.calls[0][1]).not.toHaveProperty('baseInstructions')
  expect(f.request.mock.calls[0][1]).toMatchObject({
    config: { 'mcp_servers.example.enabled': false }
  })
  expect(f.request.mock.calls[1][1]).toMatchObject({
    input: [{ type: 'text', text: 'Explain the project' }]
  })
  await f.owner.close()
})

it('refuses a Personal thread when effective isolated thread configuration is unavailable', async () => {
  const f = fixture({ personal: true, prompt: 'Read project', readThreadConfig: () => null })
  await expect(f.owner.start()).rejects.toThrow('PERSONAL_THREAD_CONFIG_UNPROVEN')
  expect(f.request).not.toHaveBeenCalled()
})
