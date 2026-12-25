import { once } from 'node:events'
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { expect, it, vi } from 'vitest'
import { createTeamRelay } from '../../../config/team-relay/server'
import {
  LOCAL_HTTPS_TEST_PRIVATE_KEY,
  LOCAL_HTTPS_TEST_CERTIFICATE
} from '../browser/browser-local-https-test-certificate'
import { generateKeyPair } from '../../shared/e2ee-crypto'
import { acceptTeamChannel, connectTeamChannel, type TeamChannel } from './secure-socket'
import { hostRelay, joinRelay } from './relay-transport'
import { relayStatus } from './relay-http'

function signer() {
  const pair = generateKeyPairSync('ed25519')
  return {
    publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    sign: async (data: Uint8Array) => sign(null, data, pair.privateKey),
    teamId: randomUUID(),
    hostKeys: generateKeyPair(),
    saved: () => ({}),
    save: () => {}
  }
}

it('drains long encrypted histories across the queue cap and retains a live policy rejection', async () => {
  const trust = getCACertificates()
  const host = signer(),
    member = signer()
  const stop = new AbortController()
  let blocked = false
  const server = createTeamRelay({
    key: Buffer.from(LOCAL_HTTPS_TEST_PRIVATE_KEY),
    cert: Buffer.from(LOCAL_HTTPS_TEST_CERTIFICATE),
    endpoint: 'https://127.0.0.1:0',
    allow: (device) => device === host.publicKey || !blocked
  })
  try {
    setDefaultCACertificates([LOCAL_HTTPS_TEST_CERTIFICATE])
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    if (!addr || typeof addr === 'string') {
      throw new Error('Missing address')
    }
    const endpoint = `https://127.0.0.1:${addr.port}`
    const route = { teamId: host.teamId, relay: { endpoint, host: host.publicKey } }
    const channel = Promise.withResolvers<TeamChannel>()
    const status = hostRelay(host, route, stop.signal, (socket) =>
      channel.resolve(acceptTeamChannel(socket, host.hostKeys))
    )
    await vi.waitFor(() => expect(status().status).toBe('online'), { timeout: 5000 })
    const socket = await joinRelay(member, route, stop.signal, relayStatus(endpoint, 'member'))
    const [source, target] = await Promise.all([
      channel.promise,
      connectTeamChannel(socket, host.hostKeys.publicKey)
    ])
    const read = async () => {
      for (let page = 0; page < 70; page++) {
        expect(await target.receive()).toEqual({ page })
      }
    }
    const write = async () => {
      for (let page = 0; page < 70; page++) {
        source.send({ page })
        await source.drain?.()
      }
    }
    await Promise.all([read(), write()])
    server.prependListener('request', (req) => {
      if (req.headers['x-team-device'] === member.publicKey && req.url === '/relay/v1/messages') {
        blocked = true
      }
    })
    await vi.waitFor(() => expect(target.signal.aborted).toBe(true), { timeout: 5000 })
    expect(socket.failure).toMatchObject({ reason: 'denied' })
  } finally {
    stop.abort()
    setDefaultCACertificates(trust)
    server.close()
    server.closeAllConnections()
  }
}, 30000)
