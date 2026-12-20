import { randomBytes } from 'node:crypto'
import { createSocket, type Socket } from 'node:dgram'
import { once } from 'node:events'
import { isIPv4 } from 'node:net'
import { networkInterfaces } from 'node:os'
import { z } from 'zod'
import { publicKeyFromBase64, publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { lanLabel, lanOffer, type LanOffer } from '../../shared/lan-team'
import { isVirtualBridgeInterface } from '../../shared/pairing-address-auto-selection'
import { classifyRemotePairingHostname } from '../../shared/remote-pairing-address'
import { vpnInterfaces } from './vpn-binding'

const group = '239.255.68.67'
const discoveryPort = 48473
const maxOffers = 32
const windowMs = 1200

function privateV4(address: string) {
  return isIPv4(address) && classifyRemotePairingHostname(address) === 'lan'
}

function numeric(address: string) {
  return address.split('.').reduce((ip, octet) => (ip << 8) | Number(octet), 0)
}

function interfacesFor(peer?: string): Map<string, string> {
  if (peer !== undefined && !privateV4(peer)) {
    return new Map()
  }
  const result = new Map<string, string>()
  try {
    for (const [name, entries] of Object.entries(networkInterfaces())) {
      for (const { address, internal, family, netmask } of entries ?? []) {
        if (address === peer) {
          return new Map()
        }
        if (
          internal ||
          family !== 'IPv4' ||
          isVirtualBridgeInterface(name) ||
          !privateV4(address) ||
          !isIPv4(netmask)
        ) {
          continue
        }
        const mask = numeric(netmask)
        const hosts = ~mask >>> 0
        if (hosts < 3 || hosts > 0xffffff || (hosts & (hosts + 1)) !== 0) {
          continue
        }
        const local = numeric(address)
        const candidate = peer === undefined ? local : numeric(peer)
        const validHost = (value: number) => (value & hosts) !== 0 && (value & hosts) !== hosts
        if (validHost(local) && validHost(candidate) && (local & mask) === (candidate & mask)) {
          const previous = result.get(address)
          result.set(address, previous === undefined || previous === name ? name : '')
        }
      }
    }
  } catch {
    return new Map()
  }
  return result
}

export function listLanAddresses(): string[] {
  return [...interfacesFor().keys()]
}

const interfaceName = lanLabel(32)

export function listLanOptions() {
  const entries = interfacesFor()
  const vpn = vpnInterfaces()
  return {
    ...(Object.keys(vpn).length ? { vpnInterfaces: vpn } : {}),
    addresses: [...entries.keys()],
    interfaceNames: Object.fromEntries(
      [...entries].filter(([, name]) => interfaceName.safeParse(name).success)
    )
  }
}

export function isOnLan(address: string, localAddress?: string): boolean {
  if (typeof address !== 'string') {
    return false
  }
  const addresses = interfacesFor(address)
  return localAddress === undefined ? addresses.size > 0 : addresses.has(localAddress)
}

const nonce = z.string().regex(/^[0-9a-f]{32}$/)
const query = z.strictObject({ type: z.literal('devcrew.find.v1'), nonce })
const offerSchema = lanOffer.omit({ address: true }).refine(({ hostKey }) => {
  try {
    return publicKeyToBase64(publicKeyFromBase64(hostKey)) === hostKey
  } catch {
    return false
  }
})
const reply = z.strictObject({ type: z.literal('devcrew.offer.v1'), nonce, offer: offerSchema })

function decode(bytes: Buffer): unknown {
  if (bytes.length > 512) {
    return null
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return null
  }
}

async function bind(address: string, port: number, scope: AbortController, signal: AbortSignal) {
  signal.throwIfAborted()
  const socket = createSocket({ type: 'udp4', reuseAddr: port !== 0, signal })
  socket.on('error', () => scope.abort())
  const timer = setTimeout(() => scope.abort(), 500)
  try {
    socket.bind(port, address)
    await once(socket, 'listening', { signal })
    signal.throwIfAborted()
    return socket
  } finally {
    clearTimeout(timer)
  }
}

function send(socket: Socket, message: object, address: string, port: number) {
  try {
    socket.send(JSON.stringify(message), port, address, () => {
      // Discovery is optional. Never retry through another interface.
    })
  } catch {
    // The interface may have disappeared.
  }
}

export async function advertiseTeam(
  address: string,
  offer: Omit<LanOffer, 'address'>,
  signal: AbortSignal
): Promise<void> {
  const safe = offerSchema.safeParse(offer)
  if (signal.aborted || !safe.success || !listLanAddresses().includes(address)) {
    return
  }
  const scope = new AbortController()
  const lifetime = AbortSignal.any([signal, scope.signal])
  try {
    // Unix receives multicast on the group address; Windows binds the selected adapter.
    const listener = await bind(
      process.platform === 'win32' ? address : group,
      discoveryPort,
      scope,
      lifetime
    )
    listener.addMembership(group, address)
    const responder = await bind(address, 0, scope, lifetime)
    responder.setTTL(1)
    const answered = new Set<string>()
    let nextWindow = 0
    listener.on('message', (bytes, source) => {
      if (lifetime.aborted || source.port < 1024 || bytes.length > 128) {
        return
      }
      const now = performance.now()
      if (now >= nextWindow) {
        answered.clear()
        nextWindow = now + 1000
      }
      if (answered.size >= maxOffers || answered.has(source.address)) {
        return
      }
      const request = query.safeParse(decode(bytes))
      if (request.success && isOnLan(source.address, address)) {
        answered.add(source.address)
        send(
          responder,
          { type: 'devcrew.offer.v1', nonce: request.data.nonce, offer: safe.data },
          source.address,
          source.port
        )
      }
    })
  } catch {
    scope.abort()
  }
}

export async function discoverTeams(signal: AbortSignal): Promise<LanOffer[]> {
  const addresses = listLanAddresses().slice(0, 8)
  if (signal.aborted || !addresses.length) {
    return []
  }
  const found = new Map<string, LanOffer>()
  const deadline = new AbortController()
  const lifetime = AbortSignal.any([signal, deadline.signal])
  const timer = setTimeout(() => deadline.abort(), windowMs)
  try {
    await Promise.all(
      addresses.map(async (address) => {
        const scope = new AbortController()
        const active = AbortSignal.any([lifetime, scope.signal])
        try {
          const socket = await bind(address, 0, scope, active)
          socket.setMulticastInterface(address)
          socket.setMulticastTTL(1)
          socket.setMulticastLoopback(false)
          const challenge = randomBytes(16).toString('hex')
          socket.on('message', (bytes, source) => {
            if (active.aborted || bytes.length > 512 || found.size >= maxOffers) {
              return
            }
            const response = reply.safeParse(decode(bytes))
            if (
              !response.success ||
              response.data.nonce !== challenge ||
              !isOnLan(source.address, address)
            ) {
              return
            }
            const { offer } = response.data
            const id = JSON.stringify([offer.teamId, offer.hostKey])
            if (!found.has(id)) {
              found.set(id, { ...offer, address: source.address })
            }
          })
          send(socket, { type: 'devcrew.find.v1', nonce: challenge }, group, discoveryPort)
          if (!active.aborted) {
            await once(active, 'abort')
          }
        } catch {
          scope.abort()
        }
      })
    )
    return signal.aborted ? [] : [...found.values()]
  } finally {
    clearTimeout(timer)
    deadline.abort()
  }
}
