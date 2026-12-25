import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import { expect, it, onTestFinished } from 'vitest'
import {
  LOCAL_HTTPS_TEST_PRIVATE_KEY,
  LOCAL_HTTPS_TEST_CERTIFICATE
} from '../browser/browser-local-https-test-certificate'
import { createTeamRelay } from '../../../config/team-relay/server'

const cert = Buffer.from(LOCAL_HTTPS_TEST_CERTIFICATE)
const key = Buffer.from(LOCAL_HTTPS_TEST_PRIVATE_KEY)
const team = randomUUID()
function device() {
  const pair = generateKeyPairSync('ed25519')
  return {
    key: pair.privateKey,
    id: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  }
}
const owner = device(),
  member = device(),
  other = device()
const room = { team, host: owner.id }
const data = Buffer.from('opaque encrypted bytes').toString('base64')

async function relay(allow?: (device: string, host: string, team: string) => boolean) {
  const server = createTeamRelay({ endpoint: 'https://127.0.0.1:0', key, cert, allow })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('No test endpoint')
  }
  const endpoint = `https://127.0.0.1:${address.port}`
  function signed(actor: ReturnType<typeof device>, op: string, input: object, time = Date.now()) {
    const body = JSON.stringify(op === 'register' || op === 'connect' ? { epoch, ...input } : input)
    const nonce = randomUUID()
    const hash = createHash('sha256').update(body).digest('hex')
    const proof = JSON.stringify(['devcrew.team.relay.v1', endpoint, op, String(time), nonce, hash])
    return {
      op,
      body,
      headers: {
        'content-type': 'application/json',
        'x-team-device': actor.id,
        'x-team-nonce': nonce,
        'x-team-time': String(time),
        'x-team-signature': sign(null, Buffer.from(proof), actor.key).toString('base64')
      }
    }
  }
  function post({ op, headers, body }: ReturnType<typeof signed>) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = request(
        `${endpoint}/relay/v1/${op}`,
        { ca: cert, method: 'POST', headers },
        (res) => {
          let value = ''
          res.setEncoding('utf8')
          res.on('data', (chunk) => {
            value += chunk
          })
          res.on('end', () => resolve({ status: res.statusCode!, body: value }))
          res.on('error', reject)
        }
      )
      req.on('error', reject)
      req.end(body)
    })
  }
  async function call(actor: ReturnType<typeof device>, op: string, input: object, status = 200) {
    const result = await post(signed(actor, op, input))
    expect(result.status).toBe(status)
    if (status !== 200) {
      expect(result.body).toBe('{}')
    }
    return JSON.parse(result.body) as {
      session: string
      peers: { id: string; device: string }[]
      frames: { id: string; seq: number; data: string }[]
    }
  }
  const epoch: string = JSON.parse((await post(signed(owner, 'challenge', {}))).body).epoch
  async function pair() {
    const host = (await call(owner, 'register', room)).session
    const id = (await call(member, 'connect', room)).session
    expect(id).not.toEqual(host)
    return { host, id }
  }
  return { post, call, pair, signed }
}

it('authenticates body, route, timestamp and single-use nonce without leaking errors', async () => {
  const { post, signed, call } = await relay()
  const message = signed(owner, 'register', room)
  const denied = { status: 401, body: '{}' }
  expect(await post({ ...message, body: `${message.body} ` })).toEqual(denied)
  expect(await post({ ...message, op: 'connect' })).toEqual(denied)
  expect(await post(signed(owner, 'register', room, Date.now() - 60000))).toEqual(denied)
  expect(await post(signed(owner, 'register', room, Date.now() + 60000))).toEqual(denied)
  expect((await post(message)).status).toBe(200)
  expect(await post(message)).toEqual(denied)
  await call(owner, 'register', { ...room, epoch: randomUUID() }, 409)
  await call(member, 'register', room, 403)
  await call(owner, 'messages?x=1', {}, 404)
  await call(owner, 'proxy', {}, 404)
  await call(owner, 'register', { ...room, unexpected: 'x'.repeat(1024) }, 413)
  await call(member, 'connect', { ...room, team: randomUUID() }, 404)
  await call(member, 'connect', { ...room, host: other.id }, 404)
  await call(member, 'connect', { ...room, destination: 'https://invalid.example' }, 400)
})

it('isolates sessions, directions and cumulative acknowledgements across teams', async () => {
  const { call, pair } = await relay()
  const { host, id } = await pair()
  const second = { ...room, team: randomUUID() }
  const another = await call(owner, 'register', second)
  const attack = { session: another.session, id }
  await call(owner, 'send', { ...attack, seq: 1, data }, 403)
  await call(owner, 'disconnect', attack, 403)
  await call(other, 'messages', { session: id }, 403)
  await call(other, 'messages', { session: host }, 403)
  await call(member, 'disconnect', { session: id, id }, 403)
  for (const seq of [1, 2]) {
    await call(member, 'send', { session: id, id, seq, data })
  }
  await call(member, 'send', { session: id, id, seq: 2, data })
  await call(member, 'send', { session: id, id, seq: 2, data: 'YmFk' }, 409)
  await call(owner, 'ack', { session: host, id, seq: 3 }, 409)
  const first = await call(owner, 'messages', { session: host })
  expect(first).toEqual({
    peers: [{ id, device: member.id }],
    frames: [
      { id, seq: 1, data },
      { id, seq: 2, data }
    ]
  })
  expect(await call(owner, 'messages', { session: host })).toEqual(first)
  expect((await call(member, 'messages', { session: id })).frames).toEqual([])
  await call(owner, 'ack', { session: host, id, seq: 1 })
  await call(owner, 'ack', { session: host, id, seq: 1 })
  expect((await call(owner, 'messages', { session: host })).frames).toEqual([{ id, seq: 2, data }])
  await call(owner, 'ack', { session: host, id, seq: 2 })
  await call(member, 'send', { session: id, id, seq: 1, data }, 409)
  await call(owner, 'send', { session: host, id, seq: 1, data })
  expect(await call(member, 'messages', { session: id })).toEqual({
    peers: [],
    frames: [{ id, seq: 1, data }]
  })
  await call(owner, 'disconnect', { session: host, id })
  await call(member, 'messages', { session: id }, 410)
  expect((await call(owner, 'messages', { session: host })).peers).toEqual([])
})

it('retires gaps, old member sessions and their unread frames on reconnect or host replacement', async () => {
  const { call, pair } = await relay()
  const { host, id } = await pair()
  await call(member, 'send', { session: id, id, seq: 2, data }, 409)
  await call(member, 'messages', { session: id }, 410)
  const fresh = (await call(member, 'connect', room)).session
  await call(member, 'send', { session: fresh, id: fresh, seq: 1, data })
  const next = await call(member, 'connect', room)
  expect((await call(owner, 'messages', { session: host })).frames).toEqual([])
  await call(member, 'messages', { session: fresh }, 410)
  await call(owner, 'register', room)
  await call(member, 'messages', next, 410)
  await call(owner, 'messages', { session: host }, 410)
})

it('fails closed if the authorization policy changes during a session', async () => {
  let approved = true
  const { call, pair } = await relay(
    (device, host, scope) =>
      host === owner.id && scope === team && (device === owner.id || approved)
  )
  const { id, host } = await pair()
  await call(owner, 'send', { session: host, id, seq: 1, data })
  approved = false
  await call(member, 'messages', { session: id }, 403)
  await call(member, 'connect', room, 403)
  expect((await call(owner, 'messages', { session: host })).peers).toEqual([])
})

it('applies backpressure without silent drops and enforces canonical base64 and byte caps', async () => {
  const { call, pair } = await relay()
  const { id, host } = await pair()
  for (const payload of ['', '%%%%', Buffer.alloc(2 * 1024 * 1024 + 49).toString('base64')]) {
    await call(member, 'send', { session: id, id, seq: 1, data: payload }, 400)
  }
  const packet = Buffer.alloc(2 * 1024 * 1024 + 48).toString('base64')
  for (const seq of [1, 2, 3]) {
    await call(member, 'send', { session: id, id, seq, data: packet }, seq === 3 ? 429 : 200)
  }
  expect((await call(owner, 'messages', { session: host })).frames.map((f) => f.seq)).toEqual([1])
  await call(owner, 'ack', { session: host, id, seq: 1 })
  await call(member, 'send', { session: id, id, seq: 3, data: packet })
  expect((await call(owner, 'messages', { session: host })).frames.map((f) => f.seq)).toEqual([2])
}, 15000)

it('expires unread frames and retires both directions without requiring a new send', async () => {
  const { call, pair } = await relay()
  const { host, id } = await pair()
  await call(member, 'send', { session: id, id, seq: 1, data })
  await delay(15100)
  expect(await call(owner, 'messages', { session: host })).toEqual({ peers: [], frames: [] })
  await call(member, 'messages', { session: id }, 410)
}, 22000)

it('bounds simultaneous hosts and member sessions, and frees capacity on teardown', async () => {
  const { call, pair } = await relay()
  const { host, id } = await pair()
  for (let i = 1; i < 40; i++) {
    await call(device(), 'connect', room)
  }
  await call(other, 'connect', room, 429)
  expect((await call(owner, 'messages', { session: host })).peers).toHaveLength(40)
  await call(member, 'disconnect', { session: id })
  await call(other, 'connect', room)
  for (let i = 1; i < 16; i++) {
    await call(owner, 'register', { ...room, team: randomUUID() })
  }
  const excess = { ...room, team: randomUUID() }
  await call(owner, 'register', excess, 429)
  await call(owner, 'disconnect', { session: host })
  await call(owner, 'register', excess)
})

it('retains exactly 32 small frames per direction and frees the acknowledged slots', async () => {
  const { call, pair } = await relay()
  const { host, id } = await pair()
  for (let seq = 1; seq <= 32; seq++) {
    await call(member, 'send', { session: id, id, seq, data })
  }
  const last = { session: id, id, seq: 33, data }
  await call(member, 'send', last, 429)
  await call(owner, 'send', { session: host, id, seq: 1, data })
  expect((await call(owner, 'messages', { session: host })).frames).toHaveLength(32)
  await call(owner, 'ack', { session: host, id, seq: 32 })
  await call(member, 'send', last)
  expect((await call(owner, 'messages', { session: host })).frames).toEqual([{ id, seq: 33, data }])
})
