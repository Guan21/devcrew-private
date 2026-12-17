import { generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto'
import { once } from 'node:events'
import { it, expect, vi, onTestFinished } from 'vitest'
import { WebSocketServer } from 'ws'
import { generateKeyPair, publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { DEVELOPMENT_EVENT_VERSION } from '../../shared/development-event-schema'
import { startLanClient } from './client'
import { acceptTeamChannel, TEAM_SOCKET_MAX_PAYLOAD, type TeamChannel } from './secure-socket'
import {
  OWNERSHIP_PROTOCOL,
  DEPENDENCY_PROTOCOL,
  answer,
  enrollmentBytes,
  hello,
  principal,
  teamScope
} from './protocol'
import { isOnLan, listLanAddresses } from './network'

vi.mock('./network', () => ({
  isOnLan: vi.fn((ip: string) => ip === '127.0.0.1'),
  listLanAddresses: vi.fn(() => ['127.0.0.1'])
}))

async function fixture(v3: boolean | 'v4' = false) {
  vi.mocked(listLanAddresses).mockReturnValue(['127.0.0.1'])
  const address = '127.0.0.1'
  const hostKeys = generateKeyPair()
  const server = new WebSocketServer({
    host: address,
    port: 0,
    path: '/devcrew-team/v1',
    ...(v3
      ? { handleProtocols: () => (v3 === 'v4' ? OWNERSHIP_PROTOCOL : DEPENDENCY_PROTOCOL) }
      : {}),
    perMessageDeflate: false,
    maxPayload: TEAM_SOCKET_MAX_PAYLOAD
  })
  await once(server, 'listening')
  const bound = server.address()
  if (!bound || typeof bound === 'string') {
    throw new Error('Expected a loopback port')
  }
  const controller = new AbortController()
  onTestFinished(async () => {
    controller.abort()
    for (const socket of server.clients) {
      socket.terminate()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const identity = {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    hostKeys: generateKeyPair(),
    teamId: randomUUID(),
    sign: vi.fn(async (bytes: Uint8Array) => sign(null, bytes, privateKey) as Uint8Array),
    saved: () => ({}),
    save: vi.fn()
  }
  const joined = {
    teamId: randomUUID(),
    name: 'Team',
    hostKey: publicKeyToBase64(hostKeys.publicKey),
    address,
    port: bound.port,
    deviceName: 'Desktop'
  }
  const device = principal(identity.publicKey)
  const { projectId } = teamScope(joined)
  const secret = randomBytes(24).toString('hex')
  function challenge(overrides: Record<string, unknown> = {}) {
    return Buffer.from(
      JSON.stringify({
        domain: 'devcrew.offline-team.device.v1',
        projectId,
        ...device,
        nonce: randomBytes(32).toString('hex'),
        ...overrides
      })
    )
  }
  return {
    identity,
    joined,
    controller,
    secret,
    projectId,
    server,
    start: (invite?: string) => startLanClient(identity, joined, controller.signal, invite),
    async next() {
      const [socket] = await once(server, 'connection')
      const link = await acceptTeamChannel(socket, hostKeys)
      const request = hello.parse(await link.receive())
      expect(request).toMatchObject({
        name: joined.deviceName,
        teamId: joined.teamId,
        publicKey: identity.publicKey
      })
      if (request.enrollment) {
        expect(
          verify(
            null,
            enrollmentBytes(joined, identity.publicKey, secret),
            publicKey,
            Buffer.from(request.enrollment, 'base64')
          )
        ).toBe(true)
      }
      return { socket, link, request }
    },
    challenge,
    async approve(link: TeamChannel, head = 0) {
      const bytes = challenge()
      link.send({ type: 'challenge', bytes: bytes.toString('base64') })
      const response = answer.parse(await link.receive())
      expect(verify(null, bytes, publicKey, Buffer.from(response.signature, 'base64'))).toBe(true)
      link.send({ type: 'approved', role: 'member', head })
    },
    event(sequence: number, taskId: string, scope = projectId) {
      return {
        type: 'events',
        cursor: sequence,
        hasMore: false,
        entries: [
          {
            sequence,
            event: {
              version: DEVELOPMENT_EVENT_VERSION,
              projectId: scope,
              eventType: 'task.started',
              taskId,
              actor: { type: 'human', id: device.actorId },
              eventId: randomUUID(),
              occurredAt: new Date().toISOString(),
              source: 'offline-team-journal',
              payload: {}
            }
          }
        ]
      }
    }
  }
}

it('enrolls once, projects only complete replay, serializes sends and clears stale facts on reconnect', async () => {
  const f = await fixture()
  const first = f.next()
  const client = f.start(f.secret)
  const { socket, link, request } = await first
  expect(request.secret).toBe(f.secret)
  expect(request.enrollment).toBeTruthy()
  expect(f.identity.save).not.toHaveBeenCalled()
  await f.approve(link, 2)
  link.send(f.event(1, 'old'))
  await vi.waitFor(() => expect(f.identity.save).toHaveBeenCalledWith({ joined: f.joined }))
  expect(client.state().snapshot).toBeUndefined()
  link.send(f.event(2, 'another'))
  await vi.waitFor(() =>
    expect(client.state()).toMatchObject({
      mode: 'connected',
      role: 'member',
      snapshot: { summary: { total: 2 } }
    })
  )
  expect(JSON.stringify(client.state())).not.toContain(f.secret)
  const command = { type: 'publish', action: 'task.started', taskId: 'next' } as const
  const receipt = client.publish(command)
  expect(await client.publish(command)).toBe('conflict')
  const frame = (await link.receive()) as { requestId: string }
  expect(frame).toEqual({
    ...command,
    requestId: expect.stringMatching(/^[\da-f-]{36}$/),
    requestedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.+Z$/)
  })
  expect(command).not.toHaveProperty('requestId')
  expect(command).not.toHaveProperty('requestedAt')
  link.send({ type: 'result', result: 'ok' })
  expect(await receipt).toBe('ok')
  const interrupted = client.publish(command)
  const secondFrame = (await link.receive()) as { requestId: string }
  expect(secondFrame).toMatchObject({
    ...command,
    requestId: expect.any(String),
    requestedAt: expect.any(String)
  })
  expect(secondFrame.requestId).not.toBe(frame.requestId)
  const second = f.next()
  socket.terminate()
  expect(await interrupted).toBe('outcome_unknown')
  expect(client.state().snapshot).toBeUndefined()
  const resumed = await second
  expect(resumed.request.secret).toBeUndefined()
  expect(resumed.request.enrollment).toBeUndefined()
  await f.approve(resumed.link)
  await vi.waitFor(() => expect(client.state().snapshot?.tasks).toEqual([]))
  expect(f.identity.save).toHaveBeenCalledTimes(1)
  const retry = client.publish({ ...command, taskId: 'explicit-after-reconnect' })
  expect(await resumed.link.receive()).toMatchObject({ taskId: 'explicit-after-reconnect' })
  resumed.link.send({ type: 'result', result: 'denied' })
  expect(await retry).toBe('denied')
  resumed.link.send({ type: 'denied' })
  await vi.waitFor(() =>
    expect(client.state()).toMatchObject({ mode: 'disconnected', error: 'denied' })
  )
  expect(client.state().snapshot).toBeUndefined()
  f.controller.abort()
  expect(client.state()).toEqual({ mode: 'idle', addresses: [] })
})

it.each(['actorId', 'clientId', 'projectId', 'domain'])(
  'never signs an unrelated %s',
  async (field) => {
    const f = await fixture()
    const ready = f.next()
    const client = f.start()
    const { link } = await ready
    link.send({ type: 'challenge', bytes: f.challenge({ [field]: 'other' }).toString('base64') })
    await vi.waitFor(() => expect(client.state().error).toBe('invalid'))
    expect(f.identity.sign).not.toHaveBeenCalled()
    expect(f.identity.save).not.toHaveBeenCalled()
  }
)

it('allows a fresh join after a denied invitation and never saves it', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start(f.secret)
  const { link } = await ready
  link.send({ type: 'denied' })
  await vi.waitFor(() => expect(client.state()).toMatchObject({ mode: 'idle', error: 'denied' }))
  expect(f.identity.save).not.toHaveBeenCalled()
})

it('prevents stale approval after abort during a device signature', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start(f.secret)
  const { link } = await ready
  const pending = Promise.withResolvers<Uint8Array>()
  f.identity.sign.mockReturnValueOnce(pending.promise)
  link.send({ type: 'challenge', bytes: f.challenge().toString('base64') })
  await vi.waitFor(() => expect(f.identity.sign).toHaveBeenCalledTimes(2))
  f.controller.abort()
  pending.resolve(new Uint8Array(64))
  await vi.waitFor(() => expect(link.signal.aborted).toBe(true))
  expect(f.identity.save).not.toHaveBeenCalled()
  expect(client.state().mode).toBe('idle')
})

it('clears the map and stops on foreign batches', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link } = await ready
  await f.approve(link)
  await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
  link.send(f.event(1, 'foreign', 'other'))
  await vi.waitFor(() => expect(client.state().error).toBe('invalid'))
  expect(client.state().snapshot).toBeUndefined()
})

it('refuses an off-network invitation before dialing', async () => {
  const f = await fixture()
  vi.mocked(isOnLan).mockReturnValueOnce(false)
  const client = f.start(f.secret)
  await vi.waitFor(() => expect(client.state()).toMatchObject({ mode: 'idle', error: 'network' }))
  expect(f.server.clients.size).toBe(0)
  expect(f.identity.sign).not.toHaveBeenCalled()
})

it('clears a vanished interface and refuses to follow a replacement', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link } = await ready
  await f.approve(link)
  await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
  vi.mocked(listLanAddresses).mockReturnValue([])
  expect(client.state()).toEqual({ mode: 'reconnecting', addresses: [], error: 'network' })
  vi.mocked(listLanAddresses).mockReturnValue(['127.0.0.2'])
  expect(client.state().mode).toBe('disconnected')
})

it.each(['status', 'publish', 'ping', 'reconnect'])(
  'pins one interface and retires a changed route on %s',
  async (mode) => {
    const f = await fixture()
    const ready = f.next()
    const client = f.start()
    const { link, socket } = await ready
    await f.approve(link)
    await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
    expect(isOnLan).toHaveBeenCalledWith('127.0.0.1', '127.0.0.1')
    if (mode === 'reconnect') {
      socket.terminate()
      await vi.waitFor(() => expect(client.state().mode).toBe('reconnecting'))
    }
    vi.mocked(listLanAddresses).mockReturnValue(
      mode === 'status' ? ['127.0.0.1', '127.0.0.2'] : ['127.0.0.2']
    )
    if (mode === 'publish') {
      expect(
        await client.publish({ type: 'publish', action: 'task.started', taskId: 'ignored' })
      ).toBe('denied')
    } else if (mode === 'ping') {
      socket.ping()
      await vi.waitFor(() => expect(link.signal.aborted).toBe(true))
    }
    expect(client.state()).toEqual({ mode: 'disconnected', addresses: [], error: 'network' })
    vi.mocked(listLanAddresses).mockReturnValue(['127.0.0.1'])
    expect(client.state().mode).toBe('disconnected')
  }
)

it('fails closed if pairing cannot be stored and omits raw storage errors', async () => {
  const f = await fixture()
  f.identity.save.mockImplementation(() => {
    throw new Error(f.secret)
  })
  const ready = f.next()
  const client = f.start(f.secret)
  const { link } = await ready
  await f.approve(link)
  await vi.waitFor(() =>
    expect(client.state()).toEqual({ mode: 'idle', addresses: [], error: 'storage' })
  )
  expect(await client.publish({ type: 'publish', action: 'task.started', taskId: 'refused' })).toBe(
    'denied'
  )
})

it('expires an unresponsive host and clears the map even when the socket stays open', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link, socket } = await ready
  await f.approve(link)
  await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const seen = once(socket, 'pong')
    socket.ping()
    await seen
    await vi.advanceTimersByTimeAsync(30001)
    expect(client.state().mode).toBe('reconnecting')
    expect(client.state().snapshot).toBeUndefined()
  } finally {
    f.controller.abort()
    vi.useRealTimers()
  }
})

it('waits for the replay tail when the journal grows beyond the approved head', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link, socket } = await ready
  await f.approve(link, 1)
  link.send({ ...f.event(1, 'first'), hasMore: true })
  const pong = once(socket, 'pong')
  socket.ping()
  await pong
  expect(client.state().snapshot).toBeUndefined()
  expect(await client.publish({ type: 'publish', action: 'task.started', taskId: 'blocked' })).toBe(
    'denied'
  )
  link.send(f.event(2, 'second'))
  await vi.waitFor(() => expect(client.state().snapshot?.summary.total).toBe(2))
  f.controller.abort()
})

it('does not accept the local outcome_unknown status as a server response', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link } = await ready
  await f.approve(link)
  await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
  const pending = client.publish({ type: 'publish', action: 'task.completed', taskId: 'A' })
  await link.receive()
  link.send({ type: 'result', result: 'outcome_unknown' })
  expect(await pending).toBe('outcome_unknown')
  await vi.waitFor(() =>
    expect(client.state()).toMatchObject({ mode: 'disconnected', error: 'invalid' })
  )
})

it('marks a missing acknowledgement unknown after the reply deadline', async () => {
  const f = await fixture()
  const ready = f.next()
  const client = f.start()
  const { link } = await ready
  await f.approve(link)
  await vi.waitFor(() => expect(client.state().mode).toBe('connected'))
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    const pending = client.publish({ type: 'publish', action: 'task.completed', taskId: 'A' })
    await link.receive()
    await vi.advanceTimersByTimeAsync(8001)
    expect(await pending).toBe('outcome_unknown')
    expect(client.state().mode).toBe('reconnecting')
    expect(client.state().snapshot).toBeUndefined()
  } finally {
    f.controller.abort()
    vi.useRealTimers()
  }
})

it.each(['rollback', 'revision reuse', 'cycle', 'missing state'] as const)(
  'clears a v3 view on dependency %s',
  async (fault) => {
    const f = await fixture(true)
    const connected = f.next()
    const client = f.start()
    const { link, request, socket } = await connected
    expect(socket.protocol).toBe(DEPENDENCY_PROTOCOL)
    expect(request.overlap).toBe(true)
    await f.approve(link, 2)
    const edge = { taskId: 'web', dependsOn: 'api' }
    const reverse = { taskId: 'api', dependsOn: 'web' }
    const sessionId = randomUUID()
    const send = (dependencies: unknown) =>
      link.send({
        type: 'team.live',
        view: { sessionId, activity: [], peers: [], overlaps: [], inbox: [], dependencies }
      })
    const first = { revision: 1, links: [edge] }
    send(first)
    link.send(f.event(1, 'api'))
    link.send(f.event(2, 'web'))
    await vi.waitFor(() => expect(client.state().collaboration?.dependencies).toEqual(first))
    send(first)
    switch (fault) {
      case 'rollback':
        send({ revision: 0, links: [] })
        break
      case 'revision reuse':
        send({ revision: 1, links: [reverse] })
        break
      case 'cycle':
        send({ revision: 2, links: [edge, reverse] })
        break
      case 'missing state':
        send(undefined)
        break
    }
    await vi.waitFor(() =>
      expect(client.state()).toEqual({ mode: 'disconnected', addresses: [], error: 'invalid' })
    )
  }
)

it.each(['rollback', 'rewrite', 'missing', 'duplicate'])(
  'rejects v4 ownership %s without exposing unreplayed tasks',
  async (fault) => {
    const f = await fixture('v4')
    const connected = f.next()
    const client = f.start()
    const { link, socket } = await connected
    expect(socket.protocol).toBe(OWNERSHIP_PROTOCOL)
    await f.approve(link, 0)
    const assignment = { taskId: 'web', deviceId: 'a'.repeat(24), revision: 1 }
    const sessionId = randomUUID()
    const send = (ownership: unknown) =>
      link.send({
        type: 'team.live',
        view: {
          sessionId,
          activity: [],
          peers: [],
          inbox: [],
          overlaps: [],
          dependencies: { revision: 0, links: [] },
          ownership
        }
      })
    const initial = { revision: 1, assignments: [assignment] }
    send(initial)
    await vi.waitFor(() => expect(client.state().collaboration?.sessionId).toBe(sessionId))
    expect(client.state().collaboration?.ownership).toBeUndefined()
    link.send(f.event(1, 'web'))
    await vi.waitFor(() => expect(client.state().collaboration?.ownership).toEqual(initial))
    send(initial)
    switch (fault) {
      case 'rollback':
        send({ revision: 0, assignments: [] })
        break
      case 'rewrite':
        send({ revision: 1, assignments: [] })
        break
      case 'missing':
        send(undefined)
        break
      case 'duplicate':
        send({ revision: 2, assignments: [assignment, { ...assignment, revision: 2 }] })
        break
    }
    await vi.waitFor(() =>
      expect(client.state()).toEqual({ mode: 'disconnected', addresses: [], error: 'invalid' })
    )
  }
)
