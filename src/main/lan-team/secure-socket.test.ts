import { once } from 'node:events'
import { expect, it, onTestFinished, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { generateKeyPair } from '../../shared/e2ee-crypto'
import { acceptTeamChannel, connectTeamChannel, TEAM_SOCKET_MAX_PAYLOAD } from './secure-socket'

async function pair() {
  const options = { maxPayload: TEAM_SOCKET_MAX_PAYLOAD, perMessageDeflate: false }
  const server = new WebSocketServer({ ...options, host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a local test port')
  }
  const accepted = once(server, 'connection')
  const client = new WebSocket(`ws://127.0.0.1:${address.port}`, options)
  onTestFinished(async () => {
    client.terminate()
    for (const peer of server.clients) {
      peer.terminate()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const [[host]] = await Promise.all([accepted, once(client, 'open')])
  return { host: host as WebSocket, client }
}

async function connected(keys = generateKeyPair()) {
  const { host, client } = await pair()
  const [incoming, outgoing] = await Promise.all([
    acceptTeamChannel(host, keys),
    connectTeamChannel(client, keys.publicKey)
  ])
  return { host, client, incoming, outgoing }
}

it('pins the host and delivers early binary frames in both directions with a single reader', async () => {
  const { host, incoming, outgoing } = await connected()
  const packet = once(host, 'message')
  const data = { message: 'local confidential payload 応答' }
  outgoing.send(data)
  outgoing.send(null)
  const [raw, binary] = await packet
  expect(binary).toBe(true)
  expect((raw as Buffer).includes(data.message)).toBe(false)
  expect(await incoming.receive()).toEqual(data)
  expect(await incoming.receive()).toBeNull()
  const pending = outgoing.receive()
  await expect(outgoing.receive()).rejects.toThrow()
  incoming.send([1, 2, 3])
  expect(await pending).toEqual([1, 2, 3])
  const closed = expect(incoming.receive()).rejects.toThrow()
  outgoing.close()
  await closed
  expect(incoming.signal.aborted).toBe(true)
  expect(() => outgoing.send({})).toThrow()
  await expect(incoming.receive()).rejects.toThrow()
})

it('rejects a different pinned host', async () => {
  const { host, client } = await pair()
  const results = await Promise.allSettled([
    acceptTeamChannel(host, generateKeyPair()),
    connectTeamChannel(client, generateKeyPair().publicKey)
  ])
  expect(results.map((r) => r.status)).toEqual(['rejected', 'rejected'])
})

it.each([0, 1])('refuses a low-order pinned public key (%s)', async (value) => {
  const { client } = await pair()
  const publicKey = new Uint8Array(32)
  publicKey[0] = value
  await expect(connectTeamChannel(client, publicKey)).rejects.toThrow()
})

it('rejects a low-order client hello before issuing a proof', async () => {
  const { host, client } = await pair()
  const refused = expect(acceptTeamChannel(host, generateKeyPair())).rejects.toThrow()
  client.send(Buffer.concat([Buffer.from('devcrew/team/socket/v1\0'), Buffer.alloc(32)]))
  await refused
})

it('refuses a sequence gap even for an authentic frame', async () => {
  const { client, incoming, outgoing } = await connected()
  vi.spyOn(client, 'send').mockImplementationOnce(() => {})
  outgoing.send('dropped')
  const denied = expect(incoming.receive()).rejects.toThrow()
  outgoing.send('next')
  await denied
  expect(incoming.signal.aborted).toBe(true)
})

it('stops writing once the transport has exceeded its byte budget', async () => {
  const { client, outgoing } = await connected()
  vi.spyOn(client, 'bufferedAmount', 'get').mockReturnValue(2 * TEAM_SOCKET_MAX_PAYLOAD)
  expect(() => outgoing.send('new')).toThrow()
  expect(outgoing.signal.aborted).toBe(true)
})

it('expires an incomplete handshake', async () => {
  const { host } = await pair()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const refused = expect(acceptTeamChannel(host, generateKeyPair())).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(8000)
    await refused
  } finally {
    vi.useRealTimers()
  }
})

it.each(['replayed', 'reflected', 'new connection', 'corrupt', 'plaintext'])(
  'refuses %s data',
  async (mode) => {
    const keys = generateKeyPair()
    const first = await connected(keys)
    const frame = once(first.host, 'message')
    first.outgoing.send({ n: 1 })
    expect(await first.incoming.receive()).toEqual({ n: 1 })
    const packet = Buffer.from((await frame)[0])
    const pair = mode === 'new connection' ? await connected(keys) : first
    const reflected = mode === 'reflected'
    const reader = reflected ? pair.outgoing : pair.incoming
    const denied = expect(reader.receive()).rejects.toThrow()
    if (mode === 'corrupt') {
      packet[0] = packet[0]! ^ 1
    }
    const sender = reflected ? pair.host : pair.client
    sender.send(mode === 'plaintext' ? '{}' : packet)
    await denied
    expect(reader.signal.aborted).toBe(true)
  }
)

it('bounds application bytes and aborts a full receive backlog', async () => {
  const { incoming, outgoing } = await connected()
  const limit = 'a'.repeat(2 * 1024 * 1024 - 2)
  outgoing.send(limit)
  expect(await incoming.receive()).toBe(limit)
  const stopped = once(incoming.signal, 'abort')
  for (let i = 0; i < 64; i++) {
    outgoing.send({ i })
  }
  await stopped
  await expect(incoming.receive()).rejects.toThrow()
  const other = await connected()
  expect(() => other.outgoing.send(`${limit}a`)).toThrow()
  expect(other.outgoing.signal.aborted).toBe(true)
})
