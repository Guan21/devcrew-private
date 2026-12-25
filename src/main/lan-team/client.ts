import { randomUUID } from 'node:crypto'
import { connectDirect } from './direct-transport'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { publicKeyFromBase64, publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { parseLanCommand, type LanState } from '../../shared/lan-team'
import type { LanCollaboration, LanCollaborationCommand } from '../../shared/lan-collaboration'
import type { LanIdentity, LanSaved } from './identity'
import { Rejected, challengeBytes, signWithin, sendHello } from './client-proof'
import { clientAddresses } from './team-route'
import { createLanProjection, visibleCollaboration } from './projection'
import * as protocol from './protocol'
import type { Failure, Publish, PublishResult } from './protocol'
import { connectTeamChannel, type TeamChannel, type TeamFrameSocket } from './secure-socket'
import { joinRelay } from './relay-transport'
import { relayStatus, RelayFailure, reportFailure } from './relay-http'

// A lost acknowledgement is a local observation, never a host verdict.
type PublicationOutcome = PublishResult | 'outcome_unknown'
type Joined = NonNullable<LanSaved['joined']>
export function startLanClient(
  identity: LanIdentity,
  joined: Joined,
  signal: AbortSignal,
  secret?: string
) {
  const device = protocol.principal(identity.publicKey)
  const destination = protocol.target.safeParse(joined)
  let paired = secret === undefined
  let state: LanState = { mode: paired ? 'reconnecting' : 'joining', addresses: [] }
  let socket: TeamFrameSocket | undefined
  const relay = joined.relay && relayStatus(joined.relay.endpoint, 'member')
  let channel: TeamChannel | undefined
  let pending: PromiseWithResolvers<PublicationOutcome> | undefined
  let replyTimer: ReturnType<typeof setTimeout> | undefined
  let retries = 0
  let localAddress: string | undefined
  let switched = false

  function route() {
    if (signal.aborted || switched || !destination.success) {
      return false
    }
    if (destination.data.relay) {
      return true
    }
    const matches = clientAddresses(destination.data)
    if (!matches.length) {
      switched = !!destination.data.vpnBinding
      return false
    }
    localAddress ??= matches[0]
    switched = matches.length !== 1 || matches[0] !== localAddress
    return !switched
  }

  function clear() {
    clearTimeout(replyTimer)
    pending?.resolve('outcome_unknown')
    pending = undefined
    const mode = !paired ? 'idle' : switched ? 'disconnected' : 'reconnecting'
    state = { mode, addresses: [], error: 'network' }
  }
  function stop() {
    secret = undefined
    clear()
    channel?.close()
    socket?.terminate()
  }
  async function session(team: Joined) {
    if (!route()) {
      throw new Rejected('network')
    }
    const pin = publicKeyFromBase64(team.hostKey)
    if (publicKeyToBase64(pin) !== team.hostKey) {
      throw new Rejected('invalid')
    }
    socket = team.relay
      ? await joinRelay(identity, { teamId: team.teamId, relay: team.relay }, signal, relay!)
      : await connectDirect(team, localAddress, signal)
    const ws = socket
    if (!route()) {
      throw new Rejected('network')
    }
    const link = await connectTeamChannel(ws, pin)
    channel = link
    let watchdog: ReturnType<typeof setTimeout> | undefined
    function check() {
      if (signal.aborted || link.signal.aborted || ws.readyState !== ws.OPEN || !route()) {
        throw new Rejected('network')
      }
    }
    function heartbeat() {
      clearTimeout(watchdog)
      if (!route()) {
        link.close()
        return
      }
      watchdog = setTimeout(() => link.close(), 30000)
    }
    async function read(timeout?: number) {
      const frame = timeout ? await protocol.receiveWithin(link, timeout) : await link.receive()
      if (protocol.denied.safeParse(frame).success) {
        throw new Rejected('denied')
      }
      check()
      return frame
    }
    link.signal.addEventListener('abort', clear, { once: true })
    try {
      check()
      await sendHello(identity, link, team, ws.protocol, secret, check)
      secret = undefined
      const { projectId } = protocol.teamScope(team)
      ws.on('ping', heartbeat)
      heartbeat()
      const prompt = await read(paired ? 7000 : 120000)
      const signature = await signWithin(identity, link, challengeBytes(prompt, projectId, device))
      check()
      link.send({ type: 'proof', signature })
      const { role, head } = protocol.approved.parse(await read(7000))
      check()
      if (!paired) {
        try {
          identity.save({ joined: team })
        } catch {
          throw new Rejected('storage')
        }
        paired = true
      }
      const projection = createLanProjection(projectId)
      let live: LanCollaboration | undefined
      function show() {
        check()
        retries = 0
        const projected = projection.view()
        state = {
          mode: 'connected',
          ...(live ? { collaboration: visibleCollaboration(live, projected.snapshot) } : {}),
          name: team.name,
          ...(team.address ? { address: team.address } : {}),
          deviceId: device.clientId,
          role,
          addresses: [],
          ...projected
        }
      }
      if (head === 0) {
        show()
      }
      let catchingUp = head > 0
      while (!signal.aborted) {
        const frame = await read(catchingUp ? 15000 : undefined)
        if (
          protocol.isLiveProtocol(ws.protocol) &&
          (frame as { type?: string } | null)?.type === 'team.live'
        ) {
          const next = protocol.liveFrame.parse(frame).view
          if (!protocol.isCurrentLiveView(ws.protocol, live, next)) {
            throw new Rejected('invalid')
          }
          live = next
          if (!catchingUp) {
            show()
          }
          continue
        }
        const reply = protocol.result.safeParse(frame)
        if (reply.success) {
          if (!pending) {
            throw new Rejected('invalid')
          }
          clearTimeout(replyTimer)
          pending.resolve(reply.data.result)
          pending = undefined
          continue
        }
        try {
          catchingUp = projection.apply(frame) || projection.cursor() < head
        } catch {
          throw new Rejected('invalid')
        }
        if (!catchingUp) {
          show()
        } else if (state.mode === 'connected') {
          state = { mode: 'reconnecting', addresses: [] }
        }
      }
    } finally {
      ws.off('ping', heartbeat)
      clearTimeout(watchdog)
      link.signal.removeEventListener('abort', clear)
    }
  }

  async function run() {
    while (!signal.aborted && !switched) {
      let retryMs = 0
      let failure: Failure = 'network'
      try {
        if (!destination.success || (secret !== undefined && !/^[a-f0-9]{48}$/.test(secret))) {
          throw new Rejected('invalid')
        }
        await session(destination.data)
      } catch (cause) {
        const error = socket?.failure ?? cause
        if (error instanceof RelayFailure) {
          retryMs = error.retryMs
          if (error.reason === 'authentication' || error.reason === 'denied') {
            failure = 'denied'
          }
        } else if (error instanceof Rejected) {
          failure = error.reason
        } else if (error instanceof z.ZodError || error instanceof SyntaxError) {
          failure = 'invalid'
        }
        if (relay) {
          reportFailure(
            relay,
            error,
            paired && failure === 'network',
            failure === 'denied' && error instanceof Rejected
          )
        }
      } finally {
        stop()
        channel = undefined
        socket = undefined
      }
      if (signal.aborted || !paired || switched || failure !== 'network') {
        state = { mode: paired ? 'disconnected' : 'idle', addresses: [], error: failure }
        return
      }
      await delay(
        Math.max(retryMs, Math.min(10000, 250 * 2 ** Math.min(6, retries++))),
        undefined,
        { signal }
      ).catch(() => {})
    }
  }

  signal.addEventListener('abort', stop, { once: true })
  void run()
  return {
    state(): LanState {
      if (signal.aborted) {
        return { mode: 'idle', addresses: [] }
      }
      if (state.mode !== 'idle' && state.mode !== 'disconnected' && !route()) {
        stop()
      }
      if (relay) {
        return structuredClone({
          ...state,
          relay: { ...relay, sync: state.mode === 'connected' ? 'current' : relay.sync }
        })
      }
      return structuredClone(joined.vpnBinding ? { ...state, vpn: true as const } : state)
    },
    async publish(input: Publish | LanCollaborationCommand): Promise<PublicationOutcome> {
      if (signal.aborted || state.mode !== 'connected' || !channel || channel.signal.aborted) {
        return 'denied'
      }
      if (!route()) {
        stop()
        return 'denied'
      }
      if (pending) {
        return 'conflict'
      }
      const command = parseLanCommand(input)
      if (command?.type === 'report' && !state.collaboration?.reports) {
        return 'denied'
      }
      if (command?.type === 'setOwner' && !state.collaboration?.ownership) {
        return 'denied'
      }
      if (!command || command.type === 'decideOverlap' || command.type === 'setDependency') {
        return 'invalid'
      }
      if (
        command.type !== 'publish' &&
        (!('sessionId' in command) ||
          !state.collaboration ||
          state.collaboration.sessionId !== command.sessionId ||
          command.teamId !== joined.teamId)
      ) {
        return 'denied'
      }
      const request = Promise.withResolvers<PublicationOutcome>()
      pending = request
      const link = channel
      replyTimer = setTimeout(() => link.close(), 8000)
      try {
        link.send({ ...command, requestId: randomUUID(), requestedAt: new Date().toISOString() })
      } catch {
        link.close()
      }
      return request.promise
    }
  }
}
