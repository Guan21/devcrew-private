import { once } from 'node:events'
import { join } from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { serve } from './host-session'
import { publicKeyToBase64 } from '../../shared/e2ee-crypto'
import type { LanOffer, LanState } from '../../shared/lan-team'
import {
  openOfflineTeamProjectJournal,
  type OfflineTeamProjectClient
} from '../offline-team-project-journal'
import { advertiseTeam } from './network'
import { acceptsPeer, hostAvailable } from './team-route'
import { acceptTeamChannel, TEAM_SOCKET_MAX_PAYLOAD } from './secure-socket'
import { createCollaboration } from './collaboration'
import { createLanReports } from './task-reports'
import { recordImpactObservation } from './overlap-review'
import type {
  LanCollaborationCommand,
  LanOverlapCommand,
  LanDependencyCommand
} from '../../shared/lan-collaboration'
import { createRoster } from './roster'
import { createLanProjection } from './projection'
import {
  TEAM_PROTOCOLS,
  isLiveProtocol,
  devicePublicKey,
  principal,
  publishTask,
  teamScope,
  type Publish
} from './protocol'
import type { LanIdentity, LanSaved } from './identity'

type Hosting = NonNullable<LanSaved['hosting']>
type Roster = ReturnType<typeof createRoster>
function listen(config: Hosting) {
  const { address, port } = config
  const server = new WebSocketServer({
    host: address,
    port,
    path: '/devcrew-team/v1',
    handleProtocols: (offered) => TEAM_PROTOCOLS.findLast((value) => offered.has(value)) ?? false,
    perMessageDeflate: false,
    maxPayload: TEAM_SOCKET_MAX_PAYLOAD,
    verifyClient: ({ origin, req }) =>
      !origin &&
      server.clients.size < 40 &&
      req.socket.localAddress === address &&
      acceptsPeer(config, req.socket.remoteAddress ?? '')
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
  const transport = config.vpnBinding ? { vpn: true as const } : {}
  if (!hostAvailable(config)) {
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
    if (!active.aborted && !hostAvailable(config)) {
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
    // Only a new team requests an ephemeral port. Pairing alone cannot restore a withdrawn grant.
    if (config.port === 0) {
      journal.setTeamMember(scope, owner, true)
      journal.setProjectRole(scope, owner, 'tech-lead')
    } else {
      const existing = journal.describeMembership(projectId, owner)
      if (
        !existing?.active ||
        existing.role !== 'tech-lead' ||
        existing.teamId !== teamId ||
        existing.organizationId !== scope.organizationId
      ) {
        throw new Error('Host access unavailable')
      }
    }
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
    const dependencies = journal.readLanDependencies(scope, owner)
    if (!dependencies) {
      throw new Error('Team dependency journal unavailable')
    }
    const board = createCollaboration(
      config.teamId,
      owner.clientId,
      active,
      () => session.client.canRead(projectId),
      () => {
        refresh(session.client)
        return projection.view().snapshot!
      },
      Date.now,
      dependencies,
      {
        read: () => {
          const result = journal.readLanOwnership(scope, owner)
          if (!result) {
            void close()
          }
          return result
        },
        write: (id, input) => {
          if (
            !current() ||
            !roster ||
            (input.deviceId &&
              input.deviceId !== owner.clientId &&
              !roster.hasMember(input.deviceId))
          ) {
            return null
          }
          const actor = { actorId: `node-${id}`, clientId: id }
          return journal.recordLanOwner(scope, owner, actor, input)
        }
      },
      createLanReports(scope, session.client)
    )
    active.throwIfAborted()
    server = listen(config)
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
        if (!alive || !acceptsPeer(config, request.socket.remoteAddress ?? '')) {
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
            await serve(
              channel,
              journal,
              members,
              scope,
              isLiveProtocol(socket.protocol) ? board : undefined,
              socket.protocol
            )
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
    const offer: LanOffer = { name, address, port: location.port, teamId, hostKey, ...transport }
    const saved = { ...config, port: offer.port }
    const devices = createRoster(journal, identity, saved, offer)
    roster = devices
    identity.save({ hosting: saved })
    if (!config.vpnBinding) {
      await advertiseTeam(address, { name, port: offer.port, teamId, hostKey }, active)
    }
    active.throwIfAborted()
    return {
      close,
      invite: devices.invite,
      update: devices.update,
      decide(input: LanOverlapCommand | LanDependencyCommand) {
        if (!current()) {
          return 'denied' as const
        }
        return board.decide(
          input,
          (decision, impact) =>
            journal.recordLanOverlap(
              scope,
              owner,
              decision,
              impact
                ? (saved) =>
                    recordImpactObservation(session.client, scope, owner.actorId, impact, saved)
                : undefined
            ),
          (link) => journal.recordLanDependency(scope, owner, link)
        )
      },
      collaborate: (input: LanCollaborationCommand) =>
        current() ? board.apply(owner.clientId, input, session.client) : ('denied' as const),
      publish: (input: Publish) =>
        current() ? publishTask(session.client, scope, owner.actorId, input) : ('denied' as const),
      state(): LanState {
        if (!current()) {
          return { mode: 'disconnected', addresses: [], error: 'network', ...transport }
        }
        refresh(session.client)
        return {
          mode: 'hosting',
          ...transport,
          name,
          role: 'host',
          addresses: [],
          deviceId: owner.clientId,
          address: `${address}:${offer.port}`,
          ...devices.state(),
          collaboration: board.state(),
          ownerHistory: journal.readLanOwnerHistory(scope, owner),
          dependencyHistory: journal.readLanDependencyHistory(scope, owner),
          overlapHistory: journal.readLanOverlapHistory(scope, owner),
          ...projection.view()
        }
      }
    }
  } catch (error) {
    await close()
    throw error
  }
}
