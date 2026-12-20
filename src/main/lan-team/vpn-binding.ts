import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { z } from 'zod'
import { isVirtualBridgeInterface } from '../../shared/pairing-address-auto-selection'
import { classifyRemotePairingHostname } from '../../shared/remote-pairing-address'
import { lanLabel } from '../../shared/lan-team'

// Adapter names narrow the picker. They never grant membership or prove encryption.
const tunnel =
  /^(?:utun|tun|tap|wg|ppp|zt)[\d._-]|(?:^|[ _-])(?:vpn|tailscale|wireguard|wintun|openvpn|zerotier|anyconnect|forticlient|globalprotect|tunnelblick)(?:$|[ _-])/i
const adapterName = lanLabel(96).refine(
  (name) => tunnel.test(name) && !isVirtualBridgeInterface(name)
)
export function privateVpnAddress(address: string) {
  if (!isIPv4(address)) {
    return false
  }
  const type = classifyRemotePairingHostname(address)
  return type === 'lan' || type === 'tailscale'
}
export const vpnBinding = z.strictObject({
  address: z.string().refine(privateVpnAddress),
  name: adapterName
})
export type VpnBinding = z.infer<typeof vpnBinding>

export function vpnInterfaces(peer?: string): Record<string, string> {
  if (peer !== undefined && !privateVpnAddress(peer)) {
    return {}
  }
  const names = new Map<string, string>()
  const seen = new Set<string>()
  try {
    for (const [name, rows] of Object.entries(networkInterfaces())) {
      for (const row of rows ?? []) {
        if (row.family !== 'IPv4') {
          continue
        }
        const { address } = row
        if (address === peer) {
          return {}
        }
        if (seen.has(address)) {
          names.delete(address)
          continue
        }
        seen.add(address)
        if (row.internal || !privateVpnAddress(address) || !adapterName.safeParse(name).success) {
          continue
        }
        names.set(address, name)
      }
    }
  } catch {
    return {}
  }
  return Object.fromEntries(names)
}

export function vpnAvailable(binding: VpnBinding, peer?: string) {
  return vpnInterfaces(peer)[binding.address] === binding.name
}
