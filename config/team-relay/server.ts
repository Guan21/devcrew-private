import { createHash, createPublicKey, randomUUID, verify } from 'node:crypto'
import { buffer } from 'node:stream/consumers'
import type { IncomingHttpHeaders } from 'node:http'
import { createServer } from 'node:https'

type Options = {
  endpoint: string
  key: Buffer
  cert: Buffer
  allow?: (device: string, host: string, team: string) => boolean
}
type Session = { id: string; device: string; expires: number }
type Host = Session & { team: string; peers: Map<string, Member> }
type Member = Session & { host: Host; up: Queue; down: Queue }
type Frame = { id: string; seq: number; data: string }
type Queue = { frames: (Frame & { expires: number })[]; bytes: number; sent: number }

const mib = 1024 * 1024
const skew = 15000
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const operations = new Set('challenge register connect messages send ack disconnect'.split(' '))
function check(value: unknown, status = 400): asserts value {
  if (!value) {
    throw status
  }
}
function signingKey(key: string) {
  const result = createPublicKey({ format: 'der', type: 'spki', key: Buffer.from(key, 'base64') })
  check(
    result.asymmetricKeyType === 'ed25519' &&
      result.export({ format: 'der', type: 'spki' }).toString('base64') === key
  )
  return result
}
function authenticate(
  h: IncomingHttpHeaders,
  endpoint: string,
  op: string,
  bytes: Buffer,
  nonces: Map<string, number>
) {
  const device = h['x-team-device']
  const time = h['x-team-time']
  const nonce = h['x-team-nonce']
  const proof = h['x-team-signature']
  check(
    typeof device === 'string' &&
      device.length === 60 &&
      typeof nonce === 'string' &&
      uuid.test(nonce) &&
      typeof time === 'string' &&
      /^\d{13}$/.test(time) &&
      Math.abs(Number(time) - Date.now()) <= skew &&
      typeof proof === 'string' &&
      proof.length === 88 &&
      !nonces.has(device + nonce),
    401
  )
  const digest = createHash('sha256').update(bytes).digest('hex')
  const message = JSON.stringify(['devcrew.team.relay.v1', endpoint, op, time, nonce, digest])
  try {
    check(verify(null, Buffer.from(message), signingKey(device), Buffer.from(proof, 'base64')))
  } catch {
    throw 401
  }
  check(nonces.size < 20000, 429)
  nonces.set(device + nonce, Number(time) + skew)
  return device
}

function mailbox(allow: Options['allow']) {
  const epoch = randomUUID()
  const hosts = new Map<string, Host>()
  const sessions = new Map<string, Member | Host>()
  let bytes = 0
  function close(s?: Member | Host) {
    if (!s) {
      return
    }
    sessions.delete(s.id)
    if ('peers' in s) {
      hosts.delete(s.device + s.team)
      for (const member of s.peers.values()) {
        close(member)
      }
    } else {
      s.host.peers.delete(s.id)
      bytes -= s.up.bytes + s.down.bytes
    }
  }
  function sweep() {
    const now = performance.now()
    const expired = (q: Queue) => q.frames[0]?.expires <= now
    for (const s of sessions.values()) {
      if (s.expires <= now || ('host' in s && [s.up, s.down].some(expired))) {
        close(s)
      }
    }
  }
  function poll(s: Host | Member) {
    const owner = 'peers' in s
    const connections = owner ? [...s.peers.values()] : [s]
    const peers = owner ? connections.map(({ id, device }) => ({ id, device })) : []
    const frames: Frame[] = []
    let budget = 4 * mib - 8192
    for (const m of connections) {
      for (const { id, seq, data } of (owner ? m.up : m.down).frames) {
        if (data.length + 128 > budget || frames.length >= 64) {
          break
        }
        budget -= data.length + 128
        frames.push({ id, seq, data })
      }
    }
    // Rotate first priority even when a large frame fills a poll response.
    const first = connections[0]
    if (owner && first) {
      s.peers.delete(first.id)
      s.peers.set(first.id, first)
    }
    return { peers, frames }
  }
  function route(device: string, op: string, body: Record<string, unknown>) {
    sweep()
    const { host, team, session, id, seq, data } = body
    const fields = Object.keys(body).length
    const expires = performance.now() + 30000
    if (op === 'challenge' && fields === 0) {
      return { epoch }
    }
    if (op === 'register' || op === 'connect') {
      check(body.epoch === epoch, 409)
      check(fields === 3 && typeof host === 'string' && host.length === 60)
      check(typeof team === 'string' && uuid.test(team))
      signingKey(host)
      check(!allow || allow(device, host, team) === true, 403)
      const active = hosts.get(host + team)
      const s = { id: randomUUID(), device, expires }
      if (op === 'register') {
        check(device === host, 403)
        close(active)
        check(hosts.size < 16, 429)
        const room: Host = { ...s, team, peers: new Map() }
        hosts.set(host + team, room)
        sessions.set(s.id, room)
      } else {
        check(device !== host, 403)
        check(active, 404)
        close([...active.peers.values()].find((p) => p.device === device))
        check(active.peers.size < 40, 429)
        const queue = (): Queue => ({ frames: [], bytes: 0, sent: 0 })
        const peer = { ...s, host: active, up: queue(), down: queue() }
        active.peers.set(s.id, peer)
        sessions.set(s.id, peer)
      }
      return { session: s.id }
    }
    check(typeof session === 'string' && uuid.test(session))
    const s = sessions.get(session)
    check(s, 410)
    check(s.device === device, 403)
    const owner = 'peers' in s
    const room = owner ? s : s.host
    if (allow && allow(room.device, room.device, room.team) !== true) {
      close(room)
      throw 403
    }
    if (allow && !owner && allow(device, room.device, room.team) !== true) {
      close(s)
      throw 403
    }
    if (op === 'messages') {
      check(fields === 1)
      if (allow && owner) {
        for (const m of room.peers.values()) {
          if (allow(m.device, room.device, room.team) !== true) {
            close(m)
          }
        }
      }
      s.expires = expires
      return poll(s)
    }
    if (op === 'disconnect' && fields === 1) {
      close(s)
      return {}
    }
    check(typeof id === 'string' && uuid.test(id))
    const peer = sessions.get(id)
    check(peer, 410)
    check('host' in peer && peer.host === room && (owner || peer === s), 403)
    if (op === 'disconnect') {
      check(owner, 403)
      check(fields === 2)
      close(peer)
      return {}
    }
    check(typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0)
    if (op === 'ack') {
      check(fields === 3)
      const queue = owner ? peer.up : peer.down
      check(seq <= queue.sent, 409)
      while (queue.frames.length && queue.frames[0].seq <= seq) {
        const length = queue.frames.shift()!.data.length
        queue.bytes -= length
        bytes -= length
      }
      return {}
    }
    check(fields === 4 && typeof data === 'string' && data.length > 0)
    const raw = Buffer.from(data, 'base64')
    const canonical = raw.toString('base64')
    check(raw.length <= 2 * mib + 48 && canonical === data)
    const queue = owner ? peer.down : peer.up
    if (seq <= queue.sent) {
      check(
        queue.frames.some((f) => f.seq === seq && f.data === data),
        409
      )
      return {}
    }
    if (seq !== queue.sent + 1) {
      close(peer)
      throw 409
    }
    check(
      queue.frames.length < 32 &&
        queue.bytes + data.length <= 6 * mib &&
        bytes + data.length <= 64 * mib,
      429
    )
    queue.frames.push({ id: peer.id, seq, data: canonical, expires: performance.now() + 15000 })
    queue.sent = seq
    queue.bytes += data.length
    bytes += data.length
    return {}
  }
  return { sweep, route }
}

export function createTeamRelay({ endpoint, key, cert, allow }: Options) {
  if (new URL(endpoint).origin !== endpoint || !endpoint.startsWith('https://')) {
    throw new Error('Expected canonical HTTPS origin')
  }
  const store = mailbox(allow)
  const nonces = new Map<string, number>()
  const perDevice = new Map<string, number>()
  let count = 0,
    active = 0
  const server = createServer(
    { key, cert, requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 4096 },
    async (req, res) => {
      const op = req.url?.split('/')[3]
      res.setHeader('content-type', 'application/json')
      res.setHeader('cache-control', 'no-store')
      try {
        res.once('close', () => active--)
        check(++active <= 16 && ++count <= 512, 429)
        check(req.method === 'POST' && op && operations.has(op), 404)
        check(req.url === `/relay/v1/${op}`, 404)
        check(!req.headers.origin && req.headers['content-type'] === 'application/json')
        const max = op === 'send' ? 3 * mib : 1024
        const length = Number(req.headers['content-length'])
        check(Number.isInteger(length) && length > 0 && length <= max, 413)
        const raw = await buffer(req)
        check(raw.length === length)
        const address = server.address()
        check(address && typeof address !== 'string')
        const audience =
          endpoint === 'https://127.0.0.1:0' ? `https://127.0.0.1:${address.port}` : endpoint
        const device = authenticate(req.headers, audience, op, raw, nonces)
        const used = (perDevice.get(device) ?? 0) + 1
        perDevice.set(device, used)
        check(used <= 128, 429)
        const body = JSON.parse(raw.toString('utf8'))
        check(body && typeof body === 'object' && !Array.isArray(body))
        res.end(JSON.stringify(store.route(device, op, body)))
      } catch (error) {
        if (!req.complete) {
          res.setHeader('connection', 'close')
        }
        res.statusCode = typeof error === 'number' ? error : 400
        if (res.statusCode === 429) {
          res.setHeader('retry-after', '1')
        }
        res.end('{}')
      }
    }
  )
  server.maxConnections = 96
  server.setTimeout(10000)
  const timer = setInterval(() => {
    count = 0
    perDevice.clear()
    store.sweep()
    const now = Date.now()
    for (const [nonce, until] of nonces) {
      if (until < now) {
        nonces.delete(nonce)
      }
    }
  }, 1000).unref()
  server.once('close', () => clearInterval(timer))
  return server
}
