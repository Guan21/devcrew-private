import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { networkInterfaces, type NetworkInterfaceInfoIPv4 } from 'node:os'
import { expect, it, vi, afterEach } from 'vitest'
import { parseLanCommand } from '../../shared/lan-team'
import { createInvite, readLanInvite, target } from './protocol'
import { confirmation } from './confirmation'
import { listLanOptions, isOnLan } from './network'
import {
  acceptsPeer,
  bindTeamAddress,
  clientAddresses,
  hostAvailable,
  joinTeamAddress
} from './team-route'

vi.mock('node:os', async (original) => ({
  ...(await original<object>()),
  networkInterfaces: vi.fn()
}))
afterEach(() => {
  vi.resetAllMocks()
})
const adapter = (address: string, netmask = '255.255.255.255'): NetworkInterfaceInfoIPv4 => ({
  family: 'IPv4',
  internal: false,
  address,
  netmask,
  mac: '',
  cidr: null
})
const device = '10.203.2.1'
const remote = '10.203.1.1'
const offer = {
  name: 'Dev',
  address: remote,
  port: 23456,
  teamId: randomUUID(),
  hostKey: Buffer.alloc(32, 5).toString('base64')
}

it.each(['wg0', 'utun8', 'tun0', 'WireGuard Tunnel', 'Tailscale', 'OpenVPN Connect'])(
  'pins %s on a /32 and drops a replaced interface',
  (name) => {
    const os = vi.mocked(networkInterfaces)
    os.mockReturnValue({ [name]: [adapter(device)] })
    expect(listLanOptions().addresses).toEqual([])
    expect(listLanOptions().vpnInterfaces).toEqual({ [device]: name })
    const host = bindTeamAddress(device, true)!
    const joined = joinTeamAddress({ ...offer, vpn: true }, device)!
    expect(hostAvailable(host)).toBe(true)
    expect(acceptsPeer(host, remote)).toBe(true)
    expect(clientAddresses(joined)).toEqual([device])
    expect(bindTeamAddress(device)).toBeNull()
    expect(isOnLan(remote, device)).toBe(false)
    os.mockReturnValue({ wg9: [adapter(device)], eth0: [adapter('10.203.1.2', '255.255.255.0')] })
    expect(hostAvailable(host)).toBe(false)
    expect(acceptsPeer(host, remote)).toBe(false)
    expect(clientAddresses(joined)).toEqual([])
  }
)

it('permits a private tailnet address only through the explicitly selected tunnel', () => {
  const local = '100.123.0.4'
  vi.mocked(networkInterfaces).mockReturnValue({ Tailscale: [adapter(local)] })
  const host = bindTeamAddress(local, true)!
  expect(acceptsPeer(host, '100.82.3.4')).toBe(true)
  expect(bindTeamAddress(local)).toBeNull()
  for (const address of [
    local,
    '100.128.0.1',
    '169.254.0.1',
    '::1',
    '127.0.0.1',
    '8.8.8.8',
    'example.com',
    '0.0.0.0'
  ]) {
    expect(acceptsPeer(host, address)).toBe(false)
    expect(joinTeamAddress({ ...offer, address, vpn: true }, local)).toBeNull()
  }
})

it('refuses duplicate addresses, bridges and arbitrary adapters', () => {
  for (const name of ['Wi-Fi', 'Ethernet', 'vEthernet (VPN)', 'wg0\u202e', 'docker-vpn']) {
    vi.mocked(networkInterfaces).mockReturnValue({ [name]: [adapter(device)] })
    expect(bindTeamAddress(device, true)).toBeNull()
  }
  vi.mocked(networkInterfaces).mockReturnValue({ wg0: [adapter(device)], eth0: [adapter(device)] })
  expect(bindTeamAddress(device, true)).toBeNull()
  vi.mocked(networkInterfaces).mockImplementation(() => {
    throw new Error('missing')
  })
  expect(bindTeamAddress(device, true)).toBeNull()
})

it('separates manual VPN invitations from LAN discovery and consent', () => {
  const { code, secret } = createInvite({ ...offer, vpn: true })
  const lan = createInvite(offer).code
  const command = { type: 'join', invite: code, deviceName: 'peer', vpnAddress: device } as const
  expect(code.startsWith('DCV1.')).toBe(true)
  expect(readLanInvite(code)?.offer.vpn).toBe(true)
  expect(readLanInvite(code.replace('DCV1', 'DCT1'))).toBeNull()
  expect(readLanInvite(lan.replace('DCT1', 'DCV1'))).toBeNull()
  expect(parseLanCommand(command)).toEqual(command)
  expect(parseLanCommand({ ...command, found: offer })).toBeNull()
  expect(parseLanCommand({ ...command, vpnAddress: undefined })).toBeNull()
  expect(parseLanCommand({ ...command, invite: lan })).toBeNull()
  const detail = confirmation(command)![1]
  expect(detail).toContain(device)
  expect(detail).toContain(remote)
  expect(detail).not.toContain(secret)
})

const endpoint = 'https://relay.test:8443'
const relayOffer = {
  name: offer.name,
  teamId: offer.teamId,
  hostKey: offer.hostKey,
  relay: {
    endpoint,
    host: generateKeyPairSync('ed25519')
      .publicKey.export({ format: 'der', type: 'spki' })
      .toString('base64')
  }
}
it('requires matching approved HTTPS origin and a distinct invite before connecting', () => {
  const { code, secret } = createInvite(relayOffer)
  const command = {
    type: 'join',
    invite: code,
    deviceName: 'peer',
    relayEndpoint: endpoint
  } as const
  const host = { type: 'host', name: 'Test', relayEndpoint: endpoint } as const
  expect(code.startsWith('DCR1.')).toBe(true)
  expect(readLanInvite(code)?.offer).toEqual(relayOffer)
  expect(parseLanCommand(command)).toEqual(command)
  expect(parseLanCommand(host)).toEqual(host)
  for (const action of [host, command]) {
    const detail = confirmation(action)![1]
    expect(detail).toContain(endpoint)
    expect(detail).not.toContain(secret)
    expect(detail).not.toContain(code)
  }
  expect(confirmation({ ...command, relayEndpoint: 'https://other.test' })).toBeNull()
  for (const invalid of [
    { ...host, address: device },
    { ...host, vpn: true },
    { ...command, vpnAddress: device },
    { ...command, found: offer },
    { ...command, relayEndpoint: undefined },
    { ...command, invite: createInvite(offer).code },
    { ...command, invite: createInvite({ ...offer, vpn: true }).code }
  ]) {
    expect(parseLanCommand(invalid)).toBeNull()
  }
  expect(readLanInvite(code.replace('DCR1', 'DCT1'))).toBeNull()
  expect(readLanInvite(code.replace('DCR1', 'DCV1'))).toBeNull()
  expect(readLanInvite(createInvite(offer).code.replace('DCT1', 'DCR1'))).toBeNull()
  for (const invalid of [
    { ...relayOffer, address: device, port: 8090 },
    { ...relayOffer, vpn: true },
    { ...relayOffer, relay: { endpoint, host: 'a'.repeat(60) } },
    { ...relayOffer, relay: { endpoint, host: offer.hostKey } }
  ]) {
    const forged = Buffer.from(
      JSON.stringify({ offer: invalid, secret, expiresAt: Date.now() + 3000 })
    ).toString('base64url')
    expect(readLanInvite(`DCR1.${forged}`)).toBeNull()
  }
})
it.each([
  'http://127.0.0.1',
  'https://example.com/path',
  'https://example.com#fragment',
  'https://example.com?token=x',
  'https://user:pass@example.com',
  'https://example.com/',
  'https://example.com:443',
  'https://example.com:0',
  'https://EXAMPLE.com',
  'file:///',
  `https://${'a'.repeat(195)}`
])('rejects noncanonical relay origins (%s)', (relayEndpoint) => {
  expect(parseLanCommand({ type: 'host', name: 'test', relayEndpoint })).toBeNull()
})
it('keeps same-IP VPN rejection even when Relay is available', () => {
  const ip = '100.64.0.1'
  vi.mocked(networkInterfaces).mockReturnValue({ wg0: [adapter(ip)] })
  expect(joinTeamAddress({ ...offer, vpn: true, address: ip }, ip)).toBeNull()
  expect(acceptsPeer(bindTeamAddress(ip, true)!, ip)).toBe(false)
})

it('round trips the longest relay offer and never falls back to the direct transport', () => {
  const longEndpoint = `https://${['a'.repeat(63), 'b'.repeat(63), 'c'.repeat(60), 'xyz'].join('.')}`
  expect(longEndpoint).toHaveLength(200)
  const example = {
    ...relayOffer,
    name: '\u597d'.repeat(48),
    relay: { ...relayOffer.relay, endpoint: longEndpoint }
  }
  const { code } = createInvite(example)
  expect(readLanInvite(code)?.offer).toEqual(example)
  const joined = { ...example, deviceName: 'peer' }
  expect(target.safeParse(joined).success).toBe(true)
  expect(target.safeParse({ ...joined, address: remote, port: 12345 }).success).toBe(false)
  expect(
    target.safeParse({ ...joined, vpnBinding: { name: 'wg0', address: device } }).success
  ).toBe(false)
})
