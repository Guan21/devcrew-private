import { expect, it, vi } from 'vitest'
import { fixture, identity } from './session-native-structured-transport-fixture'
import { SESSION_NATIVE_OFFLINE_CONFIG } from './session-native-offline-launch'

const call = (params: Record<string, unknown> = {}) => ({
  id: 7,
  method: 'item/tool/call',
  params: {
    threadId: 'thread',
    turnId: 'turn',
    callId: 'call',
    tool: 'offline_echo',
    arguments: { text: 'OFFLINE_TOOL_OK' },
    ...params
  }
})
const send = (f: ReturnType<typeof fixture>, request = call()) =>
  f.openConnection.mock.calls[0][1]?.onServerRequest?.(request)
const drain = async () => {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

it('pins the READY context and disables built-in tools in the offline config', () => {
  expect(SESSION_NATIVE_OFFLINE_CONFIG).toContain('model_context_window = 6144')
  for (const tool of ['shell_tool', 'view_image', 'sleep_tool', 'multi_agent']) {
    expect(SESSION_NATIVE_OFFLINE_CONFIG).toContain(`${tool} = false`)
  }
})

it('registers only offline_echo with the measured short instructions and replies to its real request', async () => {
  const verifyEnvironment = vi.fn(async () => true)
  const f = fixture({ verifyEnvironment })
  await f.owner.start()
  expect(f.request.mock.calls[0][1]).toMatchObject({
    baseInstructions: expect.stringContaining('Do not pretend to call tools. /no_think'),
    dynamicTools: [
      {
        type: 'function',
        name: 'offline_echo',
        description: 'Return the supplied text unchanged. This tool has no side effects.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' } },
          required: ['text'],
          additionalProperties: false
        },
        deferLoading: false
      }
    ]
  })
  const before = verifyEnvironment.mock.calls.length
  send(f)
  await drain()
  expect(verifyEnvironment.mock.calls.length).toBe(before + 1)
  expect(f.connection.respond).toHaveBeenCalledExactlyOnceWith(7, {
    contentItems: [{ type: 'inputText', text: 'OFFLINE_TOOL_OK' }],
    success: true
  })
  await f.owner.close()
})

it.each([
  { threadId: 'other' },
  { turnId: 'other' },
  { tool: 'shell_command' },
  { arguments: { text: 'x'.repeat(17000) } },
  { arguments: { text: 'OFFLINE_TOOL_OK', extra: true } },
  { namespace: 'other' },
  { callId: '' }
])('rejects a mismatched or malformed call %j', async (params) => {
  const f = fixture()
  await f.owner.start()
  send(f, call(params))
  await drain()
  expect(f.connection.respond).not.toHaveBeenCalled()
  expect(f.close).toHaveBeenCalledOnce()
})

it('rejects a duplicate call before either pending environment check can reply', async () => {
  let release!: (value: boolean) => void
  const verifyEnvironment = vi.fn(async () => true)
  const f = fixture({ verifyEnvironment })
  await f.owner.start()
  verifyEnvironment.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve
      })
  )
  send(f)
  send(f)
  release(true)
  await drain()
  expect(f.connection.respond).not.toHaveBeenCalled()
  expect(f.close).toHaveBeenCalledOnce()
})

it.each(['revoke', 'environment'] as const)(
  'rechecks %s after the async tool admission',
  async (change) => {
    const verifyEnvironment = vi.fn(async () => true)
    const f = fixture({ verifyEnvironment })
    await f.owner.start()
    verifyEnvironment.mockImplementationOnce(async () => {
      if (change === 'revoke') {
        f.revoke()
      }
      return change !== 'environment'
    })
    send(f)
    await drain()
    expect(f.connection.respond).not.toHaveBeenCalled()
    expect(f.close).toHaveBeenCalledOnce()
  }
)

it('buffers an early real tool request until the turn response names its identity', async () => {
  const f = fixture()
  f.request.mockImplementation(async (method) => {
    if (method === 'thread/start') {
      return { thread: { id: 'thread' } }
    }
    send(f)
    expect(f.connection.respond).not.toHaveBeenCalled()
    return { turn: { id: 'turn' } }
  })
  await f.owner.start()
  await drain()
  expect(f.connection.respond).toHaveBeenCalledOnce()
  await f.owner.close()
})

it('records distinct real request receipt and reply submission without claiming completion', async () => {
  const evidence = vi.fn()
  const f = fixture({ recordToolEvidence: evidence })
  await f.owner.start()
  send(f)
  await drain()
  expect(evidence.mock.calls.map(([event]) => event.stage)).toEqual([
    'request-observed',
    'reply-submitted'
  ])
  expect(evidence.mock.calls[0][0]).toMatchObject({ identity, request: call() })
  expect(evidence.mock.calls[1][0]).toMatchObject({
    identity,
    requestId: 7,
    threadId: 'thread',
    turnId: 'turn',
    callId: 'call',
    writeAcknowledged: false,
    reply: { contentItems: [{ type: 'inputText', text: 'OFFLINE_TOOL_OK' }], success: true }
  })
  for (const [event] of evidence.mock.calls) {
    expect(Number.isFinite(Date.parse(event.observedAt))).toBe(true)
    expect(event.event).not.toBe('turn/completed')
  }
  await f.owner.close()
})

it('does not reply when recording the request receipt fails', async () => {
  const f = fixture({
    recordToolEvidence: () => {
      throw new Error('disk unavailable')
    }
  })
  await f.owner.start()
  send(f)
  await drain()
  expect(f.connection.respond).not.toHaveBeenCalled()
  expect(f.close).toHaveBeenCalledOnce()
})

it('does not use an early tool request to choose the provider turn', async () => {
  const f = fixture()
  f.request.mockImplementation(async (method) => {
    if (method === 'thread/start') {
      return { thread: { id: 'thread' } }
    }
    send(f, call({ turnId: 'different' }))
    return { turn: { id: 'turn' } }
  })
  await expect(f.owner.start()).rejects.toThrow('STRUCTURED_OPERATION_REVOKED')
  expect(f.connection.respond).not.toHaveBeenCalled()
})

it('preserves a submitted reply as distinct from a failed evidence write and retires the owner', async () => {
  const evidence = vi.fn((event: { stage?: string }) => {
    if (event.stage === 'reply-submitted') {
      throw new Error('disk unavailable')
    }
  })
  const f = fixture({ recordToolEvidence: evidence })
  await f.owner.start()
  send(f)
  await drain()
  expect(f.connection.respond).toHaveBeenCalledOnce()
  expect(f.close).toHaveBeenCalledOnce()
})
