import { isDeepStrictEqual } from 'node:util'
import { mkdirSync } from 'node:fs'
import {
  MAX_LAN_PROJECTS,
  parseLanCommand,
  type LanState,
  type LanCommand
} from '../../shared/lan-team'
import { hasLanIdentity, loadLanIdentity, switchLanProject, type LanIdentity } from './identity'
import { listLanOptions, discoverTeams } from './network'
import { newTeamHost, joinTeamAddress, savedConnection } from './team-route'
import { startLanHost } from './host'
import { startLanClient } from './client'
import { principal, readLanInvite, type Failure } from './protocol'

type Host = Awaited<ReturnType<typeof startLanHost>>
export function createLanController(
  directory: string,
  storage: Parameters<typeof loadLanIdentity>[1]
) {
  let identity: LanIdentity | undefined
  let host: Host | undefined
  let client: ReturnType<typeof startLanClient> | undefined
  let operation = new AbortController()
  let closed = false
  let busy = false
  let initialError: Failure | undefined
  let starting: ReturnType<typeof startLanHost> | undefined
  let draining = Promise.resolve()
  const failure = (error: Failure): LanState => ({ mode: 'idle', addresses: [], error })
  function getIdentity() {
    if (!identity) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      identity = loadLanIdentity(directory, storage)
    }
    return identity
  }
  function disconnect() {
    operation.abort()
    const activeHost = host,
      pending = starting
    host = undefined
    client = undefined
    starting = undefined
    operation = new AbortController()
    draining = Promise.all([
      draining,
      activeHost?.close(),
      pending?.then(
        (server) => server.close(),
        () => {}
      )
    ]).then(() => {})
    return draining
  }
  function idle(): LanState {
    const projects = identity?.saved().projects?.map((entry) => ({
      teamId: entry.teamId,
      name: entry.name,
      hosting: 'members' in entry
    }))
    return { mode: 'idle', ...listLanOptions(), ...(projects?.length ? { projects } : {}) }
  }
  function selectedId() {
    const selected = identity?.saved()
    return selected?.hosting?.teamId ?? selected?.joined?.teamId
  }
  function state(): LanState {
    if (closed) {
      return failure('unavailable')
    }
    if (initialError) {
      return failure(initialError)
    }
    if (host) {
      return host.state()
    }
    if (client) {
      const active = client.state()
      if (active.mode === 'idle') {
        client = undefined
        return { ...active, ...idle() }
      }
      return { ...active, deviceId: identity && principal(identity.publicKey).clientId }
    }
    const saved = identity?.saved()
    return (saved && savedConnection(saved)) ?? idle()
  }
  async function launchHost(config: Parameters<typeof startLanHost>[2], freshRelay = false) {
    const signal = operation.signal
    const launch = freshRelay
      ? startLanHost(directory, getIdentity(), config, signal, true)
      : startLanHost(directory, getIdentity(), config, signal)
    starting = launch
    try {
      const server = await launch
      if (signal.aborted || closed) {
        await server.close()
        return
      }
      host = server
    } finally {
      if (starting === launch) {
        starting = undefined
      }
    }
  }
  async function resume(explicit: boolean) {
    const owner = getIdentity()
    const saved = owner.saved()
    if (!explicit && saved.paused) {
      return
    }
    await disconnect()
    if (closed) {
      return
    }
    if (saved.hosting) {
      await launchHost(saved.hosting)
    } else if (saved.joined) {
      if (saved.paused) {
        owner.save({ joined: saved.joined })
      }
      client = startLanClient(owner, saved.joined, operation.signal)
    }
  }
  async function execute(input: LanCommand): Promise<LanState> {
    if (input.type === 'status') {
      return state()
    }
    if (initialError) {
      return failure(initialError)
    }
    if (input.type === 'park' || input.type === 'select') {
      if (host || client || !identity || !switchLanProject(identity, input.type, input.teamId)) {
        return failure('denied')
      }
      return state()
    }
    if ('teamId' in input && input.teamId && input.teamId !== selectedId()) {
      return failure('denied')
    }
    if (input.type === 'leave' || input.type === 'stop') {
      const owner = identity
      await disconnect()
      if (!closed && owner) {
        owner.save(input.type === 'stop' ? { ...owner.saved(), paused: true } : {})
      }
      return state()
    }
    if (input.type === 'resume') {
      if (state().mode !== 'disconnected') {
        return failure('denied')
      }
      await resume(true)
      return state()
    }
    if (input.type === 'discover') {
      if (state().mode !== 'idle') {
        return failure('denied')
      }
      const discovered = await discoverTeams(operation.signal)
      return { ...idle(), discovered }
    }
    if (input.type === 'host' || input.type === 'join') {
      const parked = identity?.saved().projects ?? []
      if (state().mode !== 'idle' || parked.length >= MAX_LAN_PROJECTS) {
        return failure('denied')
      }
      await disconnect()
      if (closed) {
        return failure('unavailable')
      }
      if (input.type === 'host') {
        const config = newTeamHost(input, getIdentity)
        if (!config) {
          return failure('network')
        }
        await launchHost(config, !!config.relay)
      } else {
        const parsed = readLanInvite(input.invite)
        if (!parsed) {
          return failure('invalid')
        }
        const { offer, expiresAt, secret } = parsed
        if (parked.some((entry) => entry.teamId === offer.teamId)) {
          return failure('conflict')
        }
        if (offer.relay?.endpoint !== input.relayEndpoint) {
          return failure('denied')
        }
        if (expiresAt <= Date.now()) {
          const expired = failure('expired')
          if (offer.relay) {
            expired.relay = {
              endpoint: offer.relay.endpoint,
              role: 'member',
              status: 'offline',
              authenticated: false,
              sync: 'stopped',
              diagnostic: 'expired'
            }
          }
          return expired
        }
        const binding = offer.relay ? offer : joinTeamAddress(offer, input.vpnAddress)
        if (!binding) {
          return failure('network')
        }
        if (input.found && !isDeepStrictEqual(input.found, offer)) {
          return failure('denied')
        }
        client = startLanClient(
          getIdentity(),
          { ...binding, deviceName: input.deviceName },
          operation.signal,
          secret
        )
      }
      return state()
    }
    if (input.type === 'decideOverlap' || input.type === 'setDependency') {
      const result = host?.decide(input) ?? 'denied'
      return result === 'ok' ? state() : { ...state(), error: result }
    }
    if (input.type === 'publish' || 'sessionId' in input) {
      const local = input.type === 'publish' ? host?.publish(input) : host?.collaborate(input)
      const result = local ?? (await client?.publish(input)) ?? 'denied'
      return result === 'ok' ? state() : { ...state(), error: result }
    }
    if (!host || state().mode !== 'hosting') {
      return failure('denied')
    }
    if (input.type === 'invite') {
      return { ...state(), ...host.invite() }
    }
    if ('id' in input) {
      return host.update(input.type, input.id, 'role' in input ? input.role : undefined)
        ? state()
        : { ...state(), error: 'denied' }
    }
    return failure('invalid')
  }
  return {
    async restore() {
      if (closed || busy || identity) {
        return
      }
      busy = true
      try {
        if (hasLanIdentity(directory)) {
          await resume(false)
        }
      } catch {
        if (!identity) {
          initialError = 'storage'
        }
        await disconnect()
      } finally {
        busy = false
      }
    },
    async command(value: LanCommand): Promise<LanState> {
      if (closed) {
        return failure('unavailable')
      }
      if (busy) {
        return failure('busy')
      }
      const input = parseLanCommand(value)
      if (!input) {
        return failure('invalid')
      }
      busy = true
      try {
        const result = await execute(input)
        if (closed) {
          return failure('unavailable')
        }
        const teamId = result.mode === 'idle' ? undefined : selectedId()
        return teamId ? { ...result, teamId } : result
      } catch {
        await disconnect()
        return { ...state(), error: input.type === 'host' && identity ? 'network' : 'storage' }
      } finally {
        busy = false
      }
    },
    close() {
      if (closed) {
        return draining
      }
      closed = true
      return disconnect()
    }
  }
}
