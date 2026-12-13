import { once } from 'node:events'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { z } from 'zod'
import { publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { parseLanCommand, type LanOffer, type LanState } from '../../shared/lan-team'
import {
  openOfflineTeamProjectJournal,
  type OfflineTeamProjectClient
} from '../offline-team-project-journal'
import { advertiseTeam, isOnLan, listLanAddresses } from './network'
import { acceptTeamChannel, TEAM_SOCKET_MAX_PAYLOAD, type TeamChannel } from './secure-socket'
import { createRoster } from './roster'
import { createLanProjection } from './projection'
import {
  answer,
  devicePublicKey,
  hello,
  principal,
  publishTask,
  receiveWithin,
  teamScope,
  type Publish
} from './protocol'
import type { LanIdentity, LanSaved } from './identity'

type Journal = ReturnType<typeof openOfflineTeamProjectJournal>
type Hosting = NonNullable<LanSaved['hosting']>
type Roster = ReturnType<typeof createRoster>
const publication = z.looseObject({ requestId: z.uuid(), requestedAt: z.iso.datetime() })

async function streamUpdates(
  channel: TeamChannel,
  stream: NonNullable<Exclude<ReturnType<OfflineTeamProjectClient['subscribe']>, string>>
) {
  for await (const batch of stream) {
    if (batch.type === 'retired' || !stream.isCurrent()) {
      return
    }
    channel.send(batch)
  }
}

async function serve(channel: TeamChannel, journal: Journal, roster: Roster, projectId: string) {
  const request = hello.parse(await receiveWithin(channel))
  const role = await roster.authorize(request, channel)
  if (!role || channel.signal.aborted) {
    channel.send({ type: 'denied' })
    return
  }
  const who = principal(request.publicKey)
  const session = await journal.authenticateMember(
    projectId,
    who,
    async (bytes) => {
      channel.send({ type: 'challenge', bytes: Buffer.from(bytes).toString('base64') })
      const response = answer.parse(await receiveWithin(channel, 5000))
      return Buffer.from(response.signature, 'base64')
    },
    () => !channel.signal.aborted
  )
  const stream = session?.client.subscribe(projectId, 0, channel.signal)
  if (!session || !stream || typeof stream === 'string' || !stream.isCurrent()) {
    channel.send({ type: 'denied' })
    return
  }
  roster.attach(who.clientId, channel)
  channel.send({ type: 'approved', role, head: stream.cursor })
  const writes = async () => {
    let windowStart = performance.now(),
      count = 0
    while (!channel.signal.aborted) {
      const { requestId, requestedAt, ...command } = publication.parse(await channel.receive())
      const update = parseLanCommand(command)
      if (performance.now() - windowStart >= 1000) {
        windowStart = performance.now()
        count = 0
      }
      if (++count > 8 || update?.type !== 'publish' || !stream.isCurrent()) {
        return
      }
      const result = publishTask(
        session.client,
        projectId,
        who.actorId,
        update,
        requestId,
        requestedAt
      )
      channel.send({ type: 'result', result })
    }
  }
  await Promise.race([streamUpdates(channel, stream), writes()])
}

function listen(address: string, port: number) {
  const server = new WebSocketServer({
    host: address,
    port,
    path: '/devcrew-team/v1',
    perMessageDeflate: false,
    maxPayload: TEAM_SOCKET_MAX_PAYLOAD,
    verifyClient: ({ origin, req }) =>
      !origin &&
      server.clients.size < 40 &&
      req.socket.localAddress === address &&
      isOnLan(req.socket.remoteAddress ?? '', address)
  })
  return server
}

export async function startLanHost(
  directory: string,
  identity: LanIdentity,
  config: Hosting,
  signal: AbortSignal
) {
  signal.throwIfAborted()
  const { address, name, teamId } = config
  if (!listLanAddresses().includes(address)) {
    throw new Error('Interface unavailable')
  }
  const journal = openOfflineTeamProjectJournal(join(directory, `${teamId}.sqlite`))
  const lifetime = new AbortController()
  const active = AbortSignal.any([signal, lifetime.signal])
  let server: WebSocketServer | undefined
  let roster: Roster | undefined
  let stopped: Promise<void> | undefined
  const close = () => {
    if (stopped) {
      return stopped
    }
    const done = Promise.withResolvers<void>()
    stopped = done.promise
    lifetime.abort()
    signal.removeEventListener('abort', close)
    roster?.close()
    if (server) {
      for (const socket of server.clients) {
        socket.terminate()
      }
      server.close(() => done.resolve())
    } else {
      done.resolve()
    }
    journal.close()
    return stopped
  }
  signal.addEventListener('abort', close, { once: true })
  function current() {
    if (!active.aborted && !listLanAddresses().includes(address)) {
      void close()
    }
    return !active.aborted
  }
  const monitor = setInterval(current, 3000)
  active.addEventListener('abort', () => clearInterval(monitor), { once: true })
  try {
    const hostKey = publicKeyToBase64(identity.hostKeys.publicKey)
    const scope = teamScope({ teamId, hostKey })
    const { projectId } = scope
    const owner = principal(identity.publicKey)
    journal.setTeamMember(scope, owner, true)
    journal.setProjectRole(scope, owner, 'tech-lead')
    journal.registerDevice(owner, devicePublicKey(identity.publicKey))
    const session = await journal.authenticateMember(
      projectId,
      owner,
      identity.sign,
      () => !active.aborted
    )
    active.throwIfAborted()
    if (!session) {
      throw new Error('Host unavailable')
    }
    const projection = createLanProjection(projectId)
    function refresh(client: OfflineTeamProjectClient) {
      while (true) {
        const batch = client.pull(projectId, projection.cursor())
        if (!batch) {
          throw new Error('Host retired')
        }
        if (batch.entries.length) {
          projection.apply({ type: 'events', ...batch })
        }
        if (!batch.hasMore) {
          return
        }
      }
    }
    refresh(session.client)
    server = listen(address, config.port)
    const listening = once(server, 'listening', { signal: active })
    server.on('error', () => void close())
    server.on('connection', (socket: WebSocket, request) => {
      if (!roster || !current()) {
        socket.terminate()
        return
      }
      const members = roster
      let alive = true
      socket.on('pong', () => {
        alive = true
      })
      const check = setInterval(() => {
        if (!alive || !isOnLan(request.socket.remoteAddress ?? '', address)) {
          socket.terminate()
          return
        }
        alive = false
        if (socket.readyState === socket.OPEN) {
          socket.ping()
        }
      }, 10000)
      socket.once('close', () => clearInterval(check))
      void acceptTeamChannel(socket, identity.hostKeys)
        .then(async (channel) => {
          try {
            await serve(channel, journal, members, projectId)
          } finally {
            channel.close()
          }
        })
        .catch(() => socket.terminate())
    })
    await listening
    active.throwIfAborted()
    const location = server.address()
    if (!location || typeof location === 'string') {
      throw new Error('Missing Team address')
    }
    const offer: LanOffer = { name, address, port: location.port, teamId, hostKey }
    const saved = { ...config, port: offer.port }
    const devices = createRoster(journal, identity, saved, offer)
    roster = devices
    identity.save({ hosting: saved })
    await advertiseTeam(address, { name, port: offer.port, teamId, hostKey }, active)
    active.throwIfAborted()
    return {
      close,
      invite: devices.invite,
      update: devices.update,
      publish: (input: Publish) =>
        current()
          ? publishTask(session.client, projectId, owner.actorId, input)
          : ('denied' as const),
      state(): LanState {
        if (!current()) {
          return { mode: 'disconnected', addresses: [], error: 'network' }
        }
        refresh(session.client)
        return {
          mode: 'hosting',
          name,
          role: 'host',
          addresses: [],
          deviceId: owner.clientId,
          address: `${address}:${offer.port}`,
          ...devices.state(),
          ...projection.view()
        }
      }
    }
  } catch (error) {
    await close()
    throw error
  }
}
