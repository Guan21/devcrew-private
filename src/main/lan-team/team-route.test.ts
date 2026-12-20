import { randomUUID } from 'node:crypto'
import { networkInterfaces, type NetworkInterfaceInfoIPv4 } from 'node:os'
import { expect, it, vi, afterEach } from 'vitest'
import { parseLanCommand } from '../../shared/lan-team'
import { createInvite, readLanInvite } from './protocol'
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
