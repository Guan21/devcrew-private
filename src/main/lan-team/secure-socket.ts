import { hkdfSync, randomBytes } from 'node:crypto'
import nacl from 'tweetnacl'
import type { RawData } from 'ws'
import {
  decryptBytes,
  deriveSharedKey,
  encryptBytes,
  generateKeyPair
} from '../../shared/e2ee-crypto'

const domain = Buffer.from('devcrew/team/socket/v1\0')
const maxJsonBytes = 2 * 1024 * 1024
const sequenceBytes = 8
const boxOverhead = nacl.box.nonceLength + nacl.box.overheadLength
export const TEAM_SOCKET_MAX_PAYLOAD = maxJsonBytes + sequenceBytes + boxOverhead

// The transport only sees binary frames. Keys and the reader live above it.
export type TeamFrameSocket = {
  readonly OPEN: number
  readonly readyState: number
  readonly bufferedAmount: number
  readonly protocol: string
  readonly failure?: Error
  drain?(): Promise<void>
  on(event: 'message', listener: (data: RawData, binary: boolean) => void): void
  on(event: 'error' | 'ping', listener: () => void): void
  once(event: 'close', listener: () => void): void
  off(event: 'message', listener: (data: RawData, binary: boolean) => void): void
  off(event: 'ping', listener: () => void): void
  send(
    frame: Uint8Array,
    options: { binary: true; compress: false },
    callback: (error?: Error) => void
  ): void
  terminate(): void
  close(): void
}

type Keys = ReturnType<typeof generateKeyPair>
export type TeamChannel = {
  drain?(): Promise<void>
  send(value: unknown): void
  receive(): Promise<unknown>
  close(): void
  signal: AbortSignal
}

function sharedSecret(keys: Keys, peer: Uint8Array) {
  // Box.before applies HSalsa20, so reject a zero X25519 output before that step.
  if (
    peer.length !== 32 ||
    peer[31]! & 128 ||
    nacl.scalarMult(keys.secretKey, peer).every((byte) => byte === 0)
  ) {
    throw new Error('Invalid Team public key')
  }
  return deriveSharedKey(keys.secretKey, peer)
}

function directions(
  shared: Uint8Array,
  salt: Uint8Array,
  host: Uint8Array,
  client: Uint8Array,
  serving: boolean
) {
  const info = Buffer.concat([domain, host, client])
  const keyMaterial = new Uint8Array(hkdfSync('sha256', shared, salt, info, 64))
  shared.fill(0)
  const toHost = keyMaterial.subarray(0, 32)
  const toClient = keyMaterial.subarray(32)
  return serving ? { send: toClient, receive: toHost } : { send: toHost, receive: toClient }
}

function establish(
  socket: TeamFrameSocket,
  role: { host: Keys } | { pin: Uint8Array }
): Promise<TeamChannel> {
  const ready = Promise.withResolvers<TeamChannel>()
  const lifetime = new AbortController()
  const queue: { value: unknown; size: number }[] = []
  let queuedBytes = 0
  let waiting: PromiseWithResolvers<unknown> | undefined
  let keys: ReturnType<typeof directions> | undefined
  let clientHello: { shared: Uint8Array; publicKey: Uint8Array; pin: Uint8Array } | undefined
  let confirmed = false
  let sent = 0
  let received = 0
  const timeout = setTimeout(fail, 6000)

  function finish(force: boolean) {
    if (lifetime.signal.aborted) {
      return
    }
    clearTimeout(timeout)
    socket.off('message', handle)
    keys?.send.fill(0)
    keys?.receive.fill(0)
    clientHello?.shared.fill(0)
    queue.length = 0
    const error = new Error('Team channel closed')
    ready.reject(error)
    waiting?.reject(error)
    waiting = undefined
    lifetime.abort()
    if (force) {
      socket.terminate()
    } else if (socket.readyState === socket.OPEN) {
      socket.close()
    }
  }
  function fail() {
    finish(true)
  }
  function write(frame: Uint8Array) {
    if (
      lifetime.signal.aborted ||
      socket.readyState !== socket.OPEN ||
      socket.bufferedAmount + frame.length > 2 * TEAM_SOCKET_MAX_PAYLOAD
    ) {
      throw new Error('Team channel unavailable')
    }
    socket.send(frame, { binary: true, compress: false }, (error) => {
      if (error) {
        fail()
      }
    })
  }
  const channel: TeamChannel = {
    signal: lifetime.signal,
    drain: socket.drain?.bind(socket),
    close: () => finish(false),
    send(value) {
      try {
        if (!keys || lifetime.signal.aborted || socket.readyState !== socket.OPEN) {
          throw new Error('Team channel unavailable')
        }
        const json = JSON.stringify(value)
        if (
          typeof json !== 'string' ||
          Buffer.byteLength(json) > maxJsonBytes ||
          !Number.isSafeInteger(++sent)
        ) {
          throw new Error('Invalid Team payload')
        }
        const message = Buffer.alloc(sequenceBytes + Buffer.byteLength(json))
        message.writeBigUInt64BE(BigInt(sent))
        message.write(json, sequenceBytes, 'utf8')
        write(encryptBytes(message, keys.send))
      } catch {
        fail()
        throw new Error('Cannot send Team frame')
      }
    },
    async receive() {
      if (lifetime.signal.aborted || socket.readyState !== socket.OPEN || waiting) {
        throw new Error('Team channel unavailable')
      }
      const next = queue.shift()
      if (next) {
        queuedBytes -= next.size
        return next.value
      }
      waiting = Promise.withResolvers<unknown>()
      return waiting.promise
    }
  }

  function handle(data: RawData, binary: boolean) {
    try {
      if (
        !binary ||
        !Buffer.isBuffer(data) ||
        data.length > TEAM_SOCKET_MAX_PAYLOAD ||
        socket.readyState !== socket.OPEN
      ) {
        return fail()
      }
      if (!keys) {
        if (clientHello) {
          if (data.length !== 32 + boxOverhead) {
            return fail()
          }
          keys = directions(
            clientHello.shared,
            data.subarray(0, 32),
            clientHello.pin,
            clientHello.publicKey,
            false
          )
          if (decryptBytes(data.subarray(32), keys.receive)?.length !== 0) {
            return fail()
          }
          write(encryptBytes(new Uint8Array(), keys.send))
        } else {
          if (
            !('host' in role) ||
            data.length !== domain.length + 32 ||
            !data.subarray(0, domain.length).equals(domain)
          ) {
            return fail()
          }
          const peer = data.subarray(domain.length)
          const salt = randomBytes(32)
          keys = directions(sharedSecret(role.host, peer), salt, role.host.publicKey, peer, true)
          write(Buffer.concat([salt, encryptBytes(new Uint8Array(), keys.send)]))
          return
        }
      } else {
        const bytes = decryptBytes(data, keys.receive)
        if (!bytes) {
          return fail()
        }
        if (confirmed) {
          if (
            bytes.length <= sequenceBytes ||
            Buffer.from(bytes.buffer, bytes.byteOffset, sequenceBytes).readBigUInt64BE() !==
              BigInt(++received)
          ) {
            return fail()
          }
          const value: unknown = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(sequenceBytes))
          )
          if (waiting) {
            const reader = waiting
            waiting = undefined
            reader.resolve(value)
          } else {
            queuedBytes += bytes.length
            if (queue.length >= 32 || queuedBytes > 2 * TEAM_SOCKET_MAX_PAYLOAD) {
              return fail()
            }
            queue.push({ value, size: bytes.length })
          }
          return
        }
        if (bytes.length !== 0) {
          return fail()
        }
      }
      confirmed = true
      clearTimeout(timeout)
      ready.resolve(channel)
    } catch {
      fail()
    }
  }

  socket.on('error', fail)
  socket.once('close', () => finish(false))
  socket.on('message', handle)
  try {
    if (socket.readyState !== socket.OPEN) {
      fail()
    } else if ('pin' in role) {
      if (!(role.pin instanceof Uint8Array) || role.pin.length !== 32) {
        throw new Error('Expected a pinned Team public key')
      }
      const client = generateKeyPair()
      const pin = Uint8Array.from(role.pin)
      try {
        clientHello = { pin, publicKey: client.publicKey, shared: sharedSecret(client, pin) }
      } finally {
        client.secretKey.fill(0)
      }
      write(Buffer.concat([domain, client.publicKey]))
    }
  } catch {
    fail()
  }
  return ready.promise
}

export function acceptTeamChannel(socket: TeamFrameSocket, hostKeys: Keys): Promise<TeamChannel> {
  return establish(socket, { host: hostKeys })
}

export function connectTeamChannel(
  socket: TeamFrameSocket,
  hostPublicKey: Uint8Array
): Promise<TeamChannel> {
  return establish(socket, { pin: hostPublicKey })
}
