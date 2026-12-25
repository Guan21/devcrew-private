import { createHash, randomUUID } from 'node:crypto'
import { Agent, request } from 'node:https'
import { z } from 'zod'
import { relayEndpoint, type LanState } from '../../shared/lan-team'
import { parseRelayRetryAfterMs } from '../../shared/relay-retry-after-header'
import type { LanIdentity } from './identity'

export type RelayState = NonNullable<LanState['relay']>
export type RelayRoute = { relay: { endpoint: string; host: string }; teamId: string }
type Diagnostic = NonNullable<RelayState['diagnostic']>
type Operation = 'challenge' | 'register' | 'connect' | 'send' | 'messages' | 'ack' | 'disconnect'

export class RelayFailure extends Error {
  readonly reason: Diagnostic
  readonly retryMs: number
  readonly limited: boolean
  constructor(reason: Diagnostic, retryMs = 0, limited = false) {
    super('Team relay request failed')
    this.limited = limited
    this.reason = reason
    this.retryMs = retryMs
  }
}

export function diagnostic(error: unknown): Diagnostic {
  return error instanceof RelayFailure ? error.reason : 'sync'
}

const statuses: Record<number, Diagnostic> = {
  401: 'authentication',
  403: 'denied',
  404: 'host_offline',
  409: 'sync',
  410: 'sync'
}
const maxResponse = 4 * 1024 * 1024
export function relayApi(identity: LanIdentity, route: RelayRoute, signal: AbortSignal) {
  const endpoint = relayEndpoint.parse(route.relay.endpoint)
  const pool = new Agent({ keepAlive: true, maxSockets: 8, maxFreeSockets: 2 })
  signal.addEventListener('abort', () => pool.destroy(), { once: true })
  async function post(operation: Operation, body: object, closing = false): Promise<unknown> {
    const data = JSON.stringify(body)
    const nonce = randomUUID()
    const time = String(Date.now())
    const digest = createHash('sha256').update(data).digest('hex')
    const proof = JSON.stringify([
      'devcrew.team.relay.v1',
      endpoint,
      operation,
      time,
      nonce,
      digest
    ])
    const signature = await identity.sign(Buffer.from(proof))
    const deadline = AbortSignal.timeout(closing ? 1500 : 5000)
    const active = closing ? deadline : AbortSignal.any([signal, deadline])
    active.throwIfAborted()
    return new Promise((resolve, reject) => {
      const req = request(
        `${endpoint}/relay/v1/${operation}`,
        {
          method: 'POST',
          agent: closing ? false : pool,
          signal: active,
          rejectUnauthorized: true,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(data),
            'x-team-device': identity.publicKey,
            'x-team-time': time,
            'x-team-nonce': nonce,
            'x-team-signature': Buffer.from(signature).toString('base64')
          }
        },
        (response) => {
          const status = response.statusCode ?? 0
          response.on('error', () => reject(new RelayFailure('unavailable')))
          if (status !== 200) {
            const retry = parseRelayRetryAfterMs(response.headers['retry-after'], 30000)
            reject(
              new RelayFailure(
                statuses[status] ?? 'unavailable',
                retry ?? (status === 429 ? 1000 : 0),
                status === 429
              )
            )
            response.destroy()
            return
          }
          const chunks: Buffer[] = []
          let size = 0
          response.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > (operation === 'messages' ? maxResponse : 1024)) {
              reject(new RelayFailure('sync'))
              response.destroy()
            } else {
              chunks.push(chunk)
            }
          })
          response.once('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            } catch {
              reject(new RelayFailure('sync'))
            }
          })
        }
      )
      req.once('error', () => reject(new RelayFailure('unreachable')))
      req.end(data)
    })
  }
  return {
    async open(hosting: boolean) {
      const { epoch } = z.strictObject({ epoch: z.uuid() }).parse(await post('challenge', {}))
      const result = await post(hosting ? 'register' : 'connect', {
        epoch,
        team: route.teamId,
        host: route.relay.host
      })
      return z.strictObject({ session: z.uuid() }).parse(result).session
    },
    post,
    disconnect(session: string, id?: string) {
      // A final signed teardown is the only request allowed after pause.
      void post('disconnect', { session, id }, !id).catch(() => {})
    }
  }
}

export function relayStatus(endpoint: string, role: RelayState['role']): RelayState {
  return { endpoint, role, status: 'connecting', authenticated: false, sync: 'pending' }
}

export function reportFailure(
  state: RelayState,
  error: unknown,
  retrying: boolean,
  denied: boolean
) {
  state.authenticated = false
  state.sync = 'stopped'
  state.status = retrying ? 'retrying' : 'offline'
  if (error instanceof RelayFailure || !state.diagnostic) {
    state.diagnostic = denied ? 'denied' : diagnostic(error)
  }
}
