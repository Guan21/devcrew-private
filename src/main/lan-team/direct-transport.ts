import { once } from 'node:events'
import { WebSocket, WebSocketServer } from 'ws'
import type { LanSaved } from './identity'
import { TEAM_PROTOCOLS } from './protocol'
import { acceptsPeer } from './team-route'
import { TEAM_SOCKET_MAX_PAYLOAD, type TeamFrameSocket } from './secure-socket'

type Hosting = NonNullable<LanSaved['hosting']>
type Direct = Extract<Hosting, { address: string }>
export function listenDirect(config: Direct, accept: (socket: TeamFrameSocket) => void) {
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
  server.on('connection', (socket: WebSocket, request) => {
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
    accept(socket)
  })
  return server
}

export async function connectDirect(
  team: { address: string; port: number },
  localAddress: string | undefined,
  signal: AbortSignal
) {
  const url = `ws://${team.address}:${team.port}/devcrew-team/v1`
  const direct = new WebSocket(url, [...TEAM_PROTOCOLS], {
    localAddress,
    agent: false,
    followRedirects: false,
    handshakeTimeout: 6000,
    maxPayload: TEAM_SOCKET_MAX_PAYLOAD,
    perMessageDeflate: false
  })

  direct.on('error', () => direct.terminate())
  try {
    await once(direct, 'open', { signal })
    return direct
  } catch (error) {
    direct.terminate()
    throw error
  }
}
