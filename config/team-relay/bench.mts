import { strict as assert } from 'node:assert'
import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { once } from 'node:events'
import { Agent, request } from 'node:https'
import { setTimeout as delay } from 'node:timers/promises'
import {
  LOCAL_HTTPS_TEST_CERTIFICATE,
  LOCAL_HTTPS_TEST_PRIVATE_KEY
} from '../../src/main/browser/browser-local-https-test-certificate.ts'
import { createTeamRelay } from './server.ts'

const cert = Buffer.from(LOCAL_HTTPS_TEST_CERTIFICATE)
const server = createTeamRelay({
  endpoint: 'https://127.0.0.1:0',
  key: Buffer.from(LOCAL_HTTPS_TEST_PRIVATE_KEY),
  cert
})
const agent = new Agent({ keepAlive: true, maxSockets: 1, ca: cert })
const team = randomUUID()
const latencies: number[] = []
function device(endpoint: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const device = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  async function post(op: string, value: object) {
    const start = performance.now()
    const body = JSON.stringify(value)
    const time = String(Date.now())
    const nonce = randomUUID()
    const hash = createHash('sha256').update(body).digest('hex')
    const proof = JSON.stringify(['devcrew.team.relay.v1', endpoint, op, time, nonce, hash])
    const signature = sign(null, Buffer.from(proof), privateKey).toString('base64')
    return new Promise<{ status: number; retry?: string; body: string }>((resolve, reject) => {
      const req = request(
        `${endpoint}/relay/v1/${op}`,
        {
          agent,
          method: 'POST',
          signal: AbortSignal.timeout(5000),
          headers: {
            'content-type': 'application/json',
            'x-team-device': device,
            'x-team-time': time,
            'x-team-nonce': nonce,
            'x-team-signature': signature
          }
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('error', reject)
          res.on('data', (chunk) => {
            text += chunk
          })
          res.on('end', () => {
            latencies.push(performance.now() - start)
            resolve({ status: res.statusCode!, retry: res.headers['retry-after'], body: text })
          })
        }
      )
      req.on('error', reject)
      req.end(body)
    })
  }
  async function ok(op: string, value: object) {
    const result = await post(op, value)
    assert.equal(result.status, 200)
    return JSON.parse(result.body)
  }
  return { device, post, ok }
}

try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert(address && typeof address !== 'string')
  const endpoint = `https://127.0.0.1:${address.port}`
  const host = device(endpoint),
    member = device(endpoint)
  const room = { team, host: host.device, epoch: (await host.ok('challenge', {})).epoch }
  const { session } = await host.ok('register', room)
  const { session: id } = await member.ok('connect', room)
  latencies.length = 0
  const frames = 40,
    frameBytes = 1024
  const startRss = process.memoryUsage.rss()
  const initialCpu = process.cpuUsage()
  const begin = performance.now()
  for (let seq = 1; seq <= frames; seq++) {
    const data = randomBytes(frameBytes).toString('base64')
    await member.ok('send', { session: id, id, seq, data })
    const received = await host.ok('messages', { session })
    assert.deepEqual(received.frames, [{ id, seq, data }])
    await host.ok('ack', { session, id, seq })
  }
  const elapsedMs = performance.now() - begin
  const cpu = process.cpuUsage(initialCpu)
  const endRss = process.memoryUsage.rss()
  const peakRss = process.resourceUsage().maxRSS * 1024
  const sorted = latencies.slice().sort((a, b) => a - b)
  const percentile = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(3))
  let polls = 0
  for (; polls < 260; polls++) {
    const response = await host.post('messages', { session })
    if (response.status === 429) {
      assert.equal(response.retry, '1')
      break
    }
    assert.equal(response.status, 200)
  }
  assert(polls < 260, 'Rate limit not reached within the bounded burst')
  await delay(1050)
  await host.ok('messages', { session })
  await host.ok('disconnect', { session })
  process.stdout.write(
    `${JSON.stringify(
      {
        platform: process.platform,
        node: process.version,
        scope:
          'single process, client + service, signed HTTPS loopback over one warm keep-alive connection',
        traffic:
          'member send, host poll + verify, host ack, random opaque payload, no Team overhead',
        frames,
        frameBytes,
        requests: sorted.length,
        elapsedMs,
        requestsPerSecond: (sorted.length * 1000) / elapsedMs,
        framesPerSecond: (frames * 1000) / elapsedMs,
        p50ms: percentile(0.5),
        p95ms: percentile(0.95),
        cpuMs: (cpu.user + cpu.system) / 1000,
        startRss,
        endRss,
        processPeakRssBytes: peakRss,
        separateRateProbe: {
          extraPollsBefore429: polls,
          perDevicePerSecond: 128,
          retryAfterSeconds: 1,
          recoveredAfter1050ms: true
        }
      },
      null,
      2
    )}\n`
  )
} finally {
  agent.destroy()
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
}
