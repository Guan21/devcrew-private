import { EventEmitter } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { z } from 'zod'
import type { LanIdentity } from './identity'
import { IMPACT_PROTOCOL } from './protocol'
import { TEAM_SOCKET_MAX_PAYLOAD, type TeamFrameSocket } from './secure-socket'
import {
  relayStatus,
  diagnostic,
  relayApi,
  RelayFailure,
  type RelayRoute,
  type RelayState
} from './relay-http'

const frame = z.strictObject({
  id: z.uuid(),
  seq: z.number().int().positive(),
  data: z.string().min(4)
})
const inbox = z.strictObject({
  peers: z.array(z.strictObject({ id: z.uuid(), device: z.string().length(60) })).max(40),
  frames: z.array(frame).max(40 * 32)
})
type Api = ReturnType<typeof relayApi>
type Accept = (socket: TeamFrameSocket, device: string) => void

class RelaySocket extends EventEmitter implements TeamFrameSocket {
  readonly protocol = IMPACT_PROTOCOL
  readonly OPEN = 1
  readyState = this.OPEN
  bufferedAmount = 0
  received = 0
  private readonly cancel = new AbortController()
  private sent = 0
  private pending = 0
  failure?: Error
  private tail = Promise.resolve()
  drain() {
    return this.tail
  }
  readonly device: string
  private readonly deliver: (seq: number, data: string) => Promise<void>

  constructor(device: string, deliver: (seq: number, data: string) => Promise<void>) {
    super()
    this.device = device
    this.deliver = deliver
  }
  send(bytes: Uint8Array, _options: unknown, callback: (error?: Error) => void) {
    if (
      this.pending >= 32 ||
      this.readyState !== this.OPEN ||
      this.bufferedAmount + bytes.length > 2 * TEAM_SOCKET_MAX_PAYLOAD
    ) {
      throw new RelayFailure('sync')
    }
    const seq = ++this.sent
    const data = Buffer.from(bytes).toString('base64')
    this.bufferedAmount += bytes.length
    this.pending++
    this.tail = this.tail.then(async () => {
      try {
        for (let tries = 0; this.readyState === this.OPEN; tries++) {
          try {
            await this.deliver(seq, data)
            break
          } catch (error) {
            if (
              !(error instanceof RelayFailure) ||
              !error.limited ||
              tries >= 3 ||
              error.retryMs > 3000
            ) {
              throw error
            }
            await wait(error.retryMs, undefined, { signal: this.cancel.signal })
          }
        }
      } catch (error) {
        if (error instanceof RelayFailure) {
          this.failure = error
        }
        callback(new RelayFailure('sync'))
        this.terminate()
        return
      } finally {
        this.bufferedAmount -= bytes.length
        this.pending--
      }
      callback()
    })
  }
  accept(seq: number, data: string) {
    if (seq <= this.received || this.readyState !== this.OPEN) {
      return
    }
    const bytes = Buffer.from(data, 'base64')
    if (
      seq !== this.received + 1 ||
      bytes.length > TEAM_SOCKET_MAX_PAYLOAD ||
      !bytes.length ||
      bytes.toString('base64') !== data
    ) {
      this.terminate()
      return
    }
    this.received = seq
    this.emit('message', bytes, true)
  }
  terminate() {
    if (this.readyState !== this.OPEN) {
      return
    }
    this.readyState = 3
    this.cancel.abort()
    this.emit('close')
  }
  close() {
    this.terminate()
  }
}

function openLink(api: Api, session: string, signal: AbortSignal, accept?: Accept) {
  const peers = new Map<string, RelaySocket>()
  function add(id: string, device: string) {
    const socket = new RelaySocket(device, async (seq, data) => {
      await api.post('send', { session, id, seq, data })
    })
    peers.set(id, socket)
    socket.once('close', () => {
      if (!signal.aborted && accept && peers.get(id) === socket) {
        api.disconnect(session, id)
      }
    })
    accept?.(socket, device)
    return socket
  }
  signal.addEventListener(
    'abort',
    () => {
      for (const socket of peers.values()) {
        socket.terminate()
      }
      peers.clear()
      api.disconnect(session)
    },
    { once: true }
  )
  return {
    add,
    async poll(host?: RelayState) {
      let idle = 0
      while (!signal.aborted) {
        const batch = inbox.parse(await api.post('messages', { session }))
        signal.throwIfAborted()
        if (accept) {
          const active = new Map(batch.peers.map((peer) => [peer.id, peer.device]))
          if (active.size !== batch.peers.length) {
            throw new RelayFailure('sync')
          }
          for (const [id, socket] of peers) {
            if (!active.has(id)) {
              peers.delete(id)
              socket.terminate()
            } else if (active.get(id) !== socket.device) {
              throw new RelayFailure('sync')
            }
          }
          for (const [id, device] of active) {
            if (!peers.has(id)) {
              add(id, device)
            }
          }
        } else if (batch.peers.length) {
          throw new RelayFailure('sync')
        }
        const acks = new Map<string, RelaySocket>()
        for (const { id, seq, data } of batch.frames) {
          const socket = peers.get(id)
          if (!socket) {
            throw new RelayFailure('sync')
          }
          socket.accept(seq, data)
          acks.set(id, socket)
        }
        for (const socket of peers.values()) {
          socket.emit('ping')
        }
        await Promise.all(
          [...acks].map(async ([id, socket]) => {
            if (socket.readyState !== socket.OPEN) {
              return
            }
            try {
              await api.post('ack', { session, id, seq: socket.received })
            } catch (error) {
              // A departing peer must not retire the host's other sessions.
              if (!accept) {
                throw error
              }
              socket.terminate()
            }
          })
        )
        if (host) {
          host.sync = 'current'
        }
        idle = batch.frames.length ? 0 : Math.min(5, idle + 1)
        await wait(Math.min(1000, 50 * 2 ** idle), undefined, { signal })
      }
    }
  }
}

export function hostRelay(
  identity: LanIdentity,
  route: RelayRoute,
  signal: AbortSignal,
  accept: Accept
) {
  const state = relayStatus(route.relay.endpoint, 'host')
  async function run() {
    let attempts = 0
    while (!signal.aborted) {
      const lifetime = new AbortController()
      const active = AbortSignal.any([signal, lifetime.signal])
      const api = relayApi(identity, route, active)
      let retry = 0
      try {
        const session = await api.open(true)
        active.throwIfAborted()
        const link = openLink(api, session, active, accept)
        state.authenticated = true
        state.status = 'online'
        state.sync = 'pending'
        delete state.diagnostic
        const start = Date.now()
        try {
          await link.poll(state)
        } finally {
          if (Date.now() - start > 15000) {
            attempts = 0
          }
        }
      } catch (error) {
        if (signal.aborted) {
          return
        }
        state.diagnostic = diagnostic(error)
        state.authenticated = false
        state.sync = 'stopped'
        if (state.diagnostic === 'authentication' || state.diagnostic === 'denied') {
          state.status = 'offline'
          return
        }
        state.status = 'retrying'
        retry = error instanceof RelayFailure ? error.retryMs : 0
      } finally {
        lifetime.abort()
      }
      await wait(Math.max(retry, Math.min(10000, 500 * 2 ** Math.min(5, attempts++))), undefined, {
        signal
      }).catch(() => {})
    }
  }
  void run()
  return () => ({ ...state })
}

export async function joinRelay(
  identity: LanIdentity,
  route: RelayRoute,
  signal: AbortSignal,
  state: RelayState
): Promise<TeamFrameSocket> {
  const lifetime = new AbortController()
  const active = AbortSignal.any([signal, lifetime.signal])
  const api = relayApi(identity, route, active)
  try {
    state.sync = 'pending'
    const session = await api.open(false)
    active.throwIfAborted()
    const link = openLink(api, session, active)
    const socket = link.add(session, route.relay.host)
    socket.once('close', () => lifetime.abort())
    state.authenticated = true
    state.status = 'online'
    delete state.diagnostic
    void link.poll().catch((error) => {
      if (!active.aborted) {
        state.diagnostic = diagnostic(error)
        if (error instanceof RelayFailure) {
          socket.failure = error
        }
      }
      socket.terminate()
    })
    return socket
  } catch (error) {
    lifetime.abort()
    throw error
  }
}
