import { isOnLan, listLanAddresses } from './network'
import { vpnAvailable, vpnInterfaces, type VpnBinding } from './vpn-binding'
import type { LanOffer } from '../../shared/lan-team'

type Route = { address: string; vpnBinding?: VpnBinding }
export function bindTeamAddress(address: string, vpn?: true): Route | null {
  if (!vpn) {
    return listLanAddresses().includes(address) ? { address } : null
  }
  const name = vpnInterfaces()[address]
  return name ? { address, vpnBinding: { name, address } } : null
}

export function joinTeamAddress({ vpn, ...offer }: LanOffer, address?: string) {
  if (!vpn) {
    return !address && isOnLan(offer.address) ? offer : null
  }
  if (!address) {
    return null
  }
  const name = vpnInterfaces(offer.address)[address]
  return name ? { ...offer, vpnBinding: { name, address } } : null
}

export function hostAvailable({ address, vpnBinding }: Route) {
  return vpnBinding
    ? vpnBinding.address === address && vpnAvailable(vpnBinding)
    : listLanAddresses().includes(address)
}
export function acceptsPeer({ address, vpnBinding }: Route, peer: string) {
  return vpnBinding
    ? vpnBinding.address === address && vpnAvailable(vpnBinding, peer)
    : isOnLan(peer, address)
}
export function clientAddresses({ address, vpnBinding }: Route) {
  if (vpnBinding) {
    return vpnAvailable(vpnBinding, address) ? [vpnBinding.address] : []
  }
  return listLanAddresses().filter((ip) => isOnLan(address, ip))
}
