import { randomUUID } from 'node:crypto'
import { isOnLan, listLanAddresses } from './network'
import { vpnAvailable, vpnInterfaces, type VpnBinding } from './vpn-binding'
import type { LanOffer, LanCommand, LanState } from '../../shared/lan-team'
import type { LanIdentity, LanSaved } from './identity'

type Route = { address: string; vpnBinding?: VpnBinding }
export function bindTeamAddress(address: string, vpn?: true): Route | null {
  if (!vpn) {
    return listLanAddresses().includes(address) ? { address } : null
  }
  const name = vpnInterfaces()[address]
  return name ? { address, vpnBinding: { name, address } } : null
}

export function newTeamHost(
  input: Extract<LanCommand, { type: 'host' }>,
  identity: () => LanIdentity
): LanSaved['hosting'] {
  const team = { name: input.name, teamId: randomUUID(), members: [] }
  if (input.relayEndpoint !== undefined) {
    return { ...team, relay: { endpoint: input.relayEndpoint, host: identity().publicKey } }
  }
  const binding = bindTeamAddress(input.address, input.vpn)
  return binding ? { ...team, ...binding, port: 0 } : undefined
}

export function savedConnection(saved: LanSaved): LanState | undefined {
  const known = saved.hosting ?? saved.joined
  if (!known) {
    return undefined
  }
  const state: LanState = {
    mode: 'disconnected',
    name: known.name,
    addresses: [],
    ...(known.vpnBinding ? { vpn: true } : {}),
    ...(saved.paused ? { pausedTeamId: known.teamId } : {})
  }
  if (known.relay) {
    state.relay = {
      endpoint: known.relay.endpoint,
      role: saved.hosting ? 'host' : 'member',
      status: saved.paused ? 'paused' : 'offline',
      authenticated: false,
      sync: 'stopped'
    }
  }
  return state
}

export function joinTeamAddress(
  { vpn, ...offer }: Extract<LanOffer, { address: string }>,
  address?: string
) {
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
