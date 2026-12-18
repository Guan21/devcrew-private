import { randomUUID } from 'node:crypto'
import { createSocket, type Socket, type SocketOptions } from 'node:dgram'
import { EventEmitter } from 'node:events'
import { networkInterfaces, type NetworkInterfaceInfoIPv4 } from 'node:os'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { advertiseTeam, discoverTeams, isOnLan, listLanAddresses, listLanOptions } from './network'

vi.mock('node:dgram', () => ({ createSocket: vi.fn() }))
vi.mock('node:os', async (original) => ({
  ...(await original<object>()),
  networkInterfaces: vi.fn()
}))

const local = '192.168.2.9'
const peer = '192.168.2.10'
const offer = {
  name: 'テスト小组',
  port: 3456,
  teamId: randomUUID(),
  hostKey: Buffer.alloc(32, 7).toString('base64')
}

function adapter(address: string, netmask = '255.255.255.0'): NetworkInterfaceInfoIPv4 {
  return { address, netmask, family: 'IPv4', internal: false, mac: '', cidr: null }
}
class FakeSocket extends EventEmitter {
  bind = vi.fn((_port: number, _address: string) => {
    void Promise.resolve().then(() => this.emit('listening'))
  })
  addMembership = vi.fn()
  setTTL = vi.fn()
  setMulticastTTL = vi.fn()
  setMulticastInterface = vi.fn()
  setMulticastLoopback = vi.fn()
  send = vi.fn((_wire: string, _port: number, _address: string, _cb?: () => void) => {})
  close = vi.fn()
  packet(value: unknown, address = peer, port = 53000) {
    this.emit('message', Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)), {
      address,
      port,
      family: 'IPv4'
    })
  }
}
const sockets: FakeSocket[] = []
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(networkInterfaces).mockReturnValue({ en0: [adapter(local)] })
  vi.mocked(createSocket).mockImplementation((options: SocketOptions) => {
    const socket = new FakeSocket()
    sockets.push(socket)
    options.signal!.addEventListener('abort', socket.close, { once: true })
    return socket as unknown as Socket
  })
})
afterEach(() => {
  sockets.length = 0
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('labels only eligible addresses and omits ambiguous and unsafe adapter names', () => {
  vi.mocked(networkInterfaces).mockReturnValue({
    'Wi-Fi': [adapter(local)],
    'vEthernet (WSL)': [adapter('192.168.3.1')],
    Ethernet: [adapter(peer)],
    duplicate: [adapter(peer)],
    'hidden\u202e': [adapter('192.168.2.6')]
  })
  expect(listLanOptions()).toEqual({
    addresses: [local, peer, '192.168.2.6'],
    interfaceNames: { [local]: 'Wi-Fi' }
  })
})

it('selects current private IPv4 adapters and exact subnet host addresses only', () => {
  vi.mocked(networkInterfaces).mockReturnValue({
    en0: [
      adapter(local),
      adapter(local),
      adapter('169.254.1.1'),
      adapter('172.32.1.2'),
      adapter('100.64.0.2')
    ],
    en1: [adapter('172.31.9.126', '255.255.255.128')],
    en2: [adapter('10.0.1.6', '255.255.252.0')],
    en3: [adapter('10.0.12.1', '255.0.255.0'), adapter('10.0.13.1', '255.255.255.254')],
    loop: [{ ...adapter('192.168.2.11'), internal: true }],
    docker0: [adapter('172.16.5.2')],
    'vEthernet (WSL)': [adapter('192.168.2.12')]
  })
  expect(listLanAddresses()).toEqual([local, '172.31.9.126', '10.0.1.6'])
  expect(isOnLan(peer, local)).toBe(true)
  expect(isOnLan(peer, '10.0.1.6')).toBe(false)
  expect(isOnLan('10.0.3.254', local)).toBe(false)
  expect(isOnLan(peer, '')).toBe(false)
  for (const valid of [peer, '172.31.9.125', '10.0.3.254', '10.0.2.0']) {
    expect(isOnLan(valid), valid).toBe(true)
  }
  for (const invalid of [
    local,
    '192.168.2.11',
    '192.168.2.12',
    '192.168.2.0',
    '192.168.2.255',
    '172.31.9.127',
    '172.31.9.129',
    '10.0.3.255',
    '10.0.4.1',
    '172.16.5.3',
    '127.0.0.1',
    '239.1.1.1',
    '1.1.1.1',
    'dev.local',
    '::ffff:192.168.2.1',
    '192.168.2.01',
    '192.168.2.10.'
  ]) {
    expect(isOnLan(invalid), invalid).toBe(false)
  }
  vi.mocked(networkInterfaces).mockImplementation(() => {
    throw new Error('unavailable')
  })
  expect(listLanAddresses()).toEqual([])
  expect(isOnLan(peer)).toBe(false)
  expect(createSocket).not.toHaveBeenCalled()
})

it('responds only to fresh local queries using the selected interface without leaking private fields', async () => {
  const host = new AbortController()
  await advertiseTeam('0.0.0.0', offer, host.signal)
  await advertiseTeam(local, { ...offer, invite: 'secret' } as typeof offer, host.signal)
  expect(sockets).toHaveLength(0)
  await advertiseTeam(local, offer, host.signal)
  const [listener, responder] = sockets as [FakeSocket, FakeSocket]
  const [group] = listener.addMembership.mock.calls[0]!
  expect(listener.bind).toHaveBeenCalledWith(
    expect.any(Number),
    process.platform === 'win32' ? local : group
  )
  expect(listener.addMembership).toHaveBeenCalledWith(group, local)
  expect(responder.bind).toHaveBeenCalledWith(0, local)
  expect(responder.setTTL).toHaveBeenCalledWith(1)
  const request = { type: 'devcrew.find.v1', nonce: 'a'.repeat(32) }
  listener.packet(request, '192.168.4.13')
  listener.packet(request, local)
  listener.packet(request, peer, 53)
  listener.packet({ ...request, extra: 'bad' })
  listener.packet({ ...request, nonce: 'bad' })
  listener.packet(Buffer.alloc(1024))
  expect(responder.send).not.toHaveBeenCalled()
  listener.packet(request)
  listener.packet(request)
  expect(responder.send).toHaveBeenCalledTimes(1)
  const [wire, port, address] = responder.send.mock.calls[0]!
  expect(JSON.parse(wire)).toEqual({ type: 'devcrew.offer.v1', nonce: request.nonce, offer })
  expect([port, address]).toEqual([53000, peer])
  expect(listener.send).not.toHaveBeenCalled()
  vi.mocked(networkInterfaces).mockReturnValue({})
  listener.packet(request, '192.168.2.15')
  host.abort()
  expect(responder.send).toHaveBeenCalledTimes(1)
  for (const socket of sockets) {
    expect(socket.close).toHaveBeenCalledOnce()
  }
})

it('uses a bounded one-hop query, source address, strict data and a nonce unique to each discovery', async () => {
  const scan = new AbortController()
  const first = discoverTeams(scan.signal)
  await vi.advanceTimersByTimeAsync(0)
  const socket = sockets[0]!
  expect(socket.bind).toHaveBeenCalledWith(0, local)
  expect(socket.setMulticastInterface).toHaveBeenCalledWith(local)
  expect(socket.setMulticastTTL).toHaveBeenCalledWith(1)
  expect(socket.setMulticastLoopback).toHaveBeenCalledWith(false)
  expect(socket.send).toHaveBeenCalledOnce()
  const [wire, port, address] = socket.send.mock.calls[0]!
  expect(address).toMatch(/^239\.255\./)
  expect(port).toBeGreaterThan(1023)
  const request = JSON.parse(wire)
  expect(request).toEqual({
    type: 'devcrew.find.v1',
    nonce: expect.stringMatching(/^[a-f0-9]{32}$/)
  })
  const response = { type: 'devcrew.offer.v1', nonce: request.nonce, offer }
  for (const invalid of [
    { port: 1023 },
    { port: 65536 },
    { port: 3456.5 },
    { port: '3456' },
    { name: '\nBad' },
    { name: ' name' },
    { name: 'a'.repeat(49) },
    { name: '\ud800' },
    { teamId: 'x' },
    { hostKey: `${offer.hostKey.slice(0, 42)}9=` },
    { hostKey: Buffer.alloc(33).toString('base64') },
    { address: '192.168.2.5' }
  ]) {
    socket.packet({ ...response, offer: { ...offer, ...invalid } })
  }
  socket.packet({ ...response, address: peer })
  socket.packet({ ...response, nonce: '0'.repeat(32) })
  socket.packet(Buffer.from('not valid JSON'))
  socket.packet(Buffer.from(`${JSON.stringify(response)}${' '.repeat(512)}`))
  socket.packet(response, '10.0.0.1')
  socket.packet(response, '192.168.2.254')
  socket.packet(response, peer)
  await vi.advanceTimersByTimeAsync(1300)
  expect(await first).toEqual([{ ...offer, address: '192.168.2.254' }])
  expect(socket.close).toHaveBeenCalledOnce()
  const second = discoverTeams(scan.signal)
  await vi.advanceTimersByTimeAsync(0)
  sockets[1]!.packet(response)
  await vi.advanceTimersByTimeAsync(1300)
  expect(await second).toEqual([])
})

it('caps results and discards partial results on cancellation', async () => {
  for (const cancel of [false, true]) {
    const scan = new AbortController()
    const pending = discoverTeams(scan.signal)
    await vi.advanceTimersByTimeAsync(0)
    const socket = sockets.at(-1)!
    const { nonce } = JSON.parse(socket.send.mock.calls[0]![0])
    for (let i = 0; i < 40; i++) {
      socket.packet({ type: 'devcrew.offer.v1', nonce, offer: { ...offer, teamId: randomUUID() } })
    }
    if (cancel) {
      scan.abort()
    }
    await vi.advanceTimersByTimeAsync(1300)
    expect(await pending).toHaveLength(cancel ? 0 : 32)
    expect(socket.close).toHaveBeenCalledOnce()
  }
})

it('keeps challenges and replies on the originating adapter when two subnets are active', async () => {
  const other = '10.9.8.6'
  const secondPeer = '10.9.8.7'
  vi.mocked(networkInterfaces).mockReturnValue({ en0: [adapter(local)], en1: [adapter(other)] })
  const scan = discoverTeams(new AbortController().signal)
  await vi.advanceTimersByTimeAsync(0)
  const [a, b] = sockets as [FakeSocket, FakeSocket]
  const request = (socket: FakeSocket) => JSON.parse(socket.send.mock.calls[0]![0])
  expect(request(a).nonce).not.toBe(request(b).nonce)
  const response = { type: 'devcrew.offer.v1', nonce: request(a).nonce, offer }
  a.packet(response, secondPeer)
  b.packet(response, secondPeer)
  a.emit('error', new Error('interface retired'))
  a.packet(response, peer)
  const valid = { ...offer, teamId: randomUUID() }
  b.packet({ ...response, nonce: request(b).nonce, offer: valid }, secondPeer)
  await vi.advanceTimersByTimeAsync(1300)
  expect(await scan).toEqual([{ ...valid, address: secondPeer }])
  expect(a.close).toHaveBeenCalledOnce()
  expect(b.close).toHaveBeenCalledOnce()
})

it('closes sockets on failed multicast membership and on interrupted or unavailable discovery', async () => {
  const host = new AbortController()
  const pending = advertiseTeam(local, offer, host.signal)
  sockets[0]!.addMembership.mockImplementation(() => {
    throw new Error('membership denied')
  })
  await pending
  expect(sockets[0]!.close).toHaveBeenCalledOnce()
  const scan = discoverTeams(host.signal)
  sockets[1]!.emit('error', new Error('bind failed'))
  expect(await scan).toEqual([])
  expect(sockets[1]!.close).toHaveBeenCalledOnce()
  const aborted = discoverTeams(host.signal)
  host.abort()
  expect(await aborted).toEqual([])
  expect(sockets[2]!.send).not.toHaveBeenCalled()
  expect(await discoverTeams(host.signal)).toEqual([])
  expect(sockets).toHaveLength(3)
  expect(vi.getTimerCount()).toBe(0)
})
