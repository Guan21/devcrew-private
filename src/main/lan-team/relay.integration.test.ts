import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { expect, it, vi } from 'vitest'
import { createTeamRelay } from '../../../config/team-relay/server'
import type { LanCommand, LanState } from '../../shared/lan-team'
import {
  LOCAL_HTTPS_TEST_CERTIFICATE,
  LOCAL_HTTPS_TEST_PRIVATE_KEY
} from '../browser/browser-local-https-test-certificate'
import { createLanController } from './controller'
import { readLanInvite } from './protocol'

type Controller = ReturnType<typeof createLanController>

function profile(directory: string) {
  const key = randomBytes(32)
  return createLanController(directory, {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const bytes = Buffer.concat([cipher.update(value), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), bytes])
    },
    decryptString(bytes) {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
      decipher.setAuthTag(bytes.subarray(12, 28))
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString()
    }
  })
}

async function send(controller: Controller, command: LanCommand) {
  const state = await controller.command(command)
  expect(state.error, command.type).toBeUndefined()
  return state
}

async function until(controller: Controller, matches: (s: LanState) => boolean) {
  return vi.waitFor(
    async () => {
      const state = await controller.command({ type: 'status' })
      const diagnostic = [state.mode, state.error, state.relay?.status, state.relay?.diagnostic]
      expect(matches(state), diagnostic.filter(Boolean).join(' ')).toBe(true)
      return state
    },
    { timeout: 24000, interval: 80 }
  )
}

const api = 'api-private-4287'
const web = 'web-private-5361'
const path = 'api/uncommitted-7956.ts'
const scope = (s: LanState) => ({ teamId: s.teamId!, sessionId: s.collaboration!.sessionId })

async function collaborate(host: Controller, member: Controller, id: string) {
  const h = await send(host, { type: 'publish', taskId: api, action: 'task.started' })
  await send(member, { type: 'publish', taskId: web, action: 'task.started' })
  const m = await until(member, (s) => s.snapshot?.tasks.length === 2)
  await send(host, { type: 'setOwner', ...scope(h), revision: 0, deviceId: id, taskId: web })
  await send(host, {
    type: 'setDependency',
    ...scope(h),
    taskId: web,
    revision: 0,
    action: 'link',
    dependsOn: api
  })
  const activity = {
    type: 'share' as const,
    ...scope(h),
    taskId: api,
    agent: 'codex' as const,
    phase: 'running' as const,
    paths: [path],
    shareId: randomUUID()
  }
  await send(host, activity)
  const live = await until(member, (s) => s.collaboration?.impacts?.length === 1)
  expect(live.collaboration?.activity).toMatchObject([
    { taskId: api, phase: 'running', agent: 'codex', paths: [path] }
  ])
  expect(live.collaboration?.impacts).toMatchObject([
    { taskId: web, sourceTaskId: api, ownerId: id, kind: 'api', basis: 'dependency', path }
  ])
  const grant = { ...activity, ...scope(m), shareId: randomUUID(), taskId: web }
  await send(member, grant)
  await until(host, (s) => s.collaboration?.activity.length === 2)
  const sync = { ...grant, type: 'sync' as const, phase: 'succeeded' as const }
  expect((await member.command({ ...sync, paths: ['src/out-of-scope.ts'] })).error).toBe('denied')
  await send(member, sync)
  await until(
    host,
    (s) =>
      s.collaboration?.activity.some((a) => a.deviceId === id && a.phase === 'succeeded') === true
  )
  await send(member, {
    type: 'handoff',
    ...scope(m),
    taskId: web,
    targetAgent: 'claude',
    recipientId: h.deviceId!,
    intent: 'review'
  })
  const inbox = await until(host, (s) => s.collaboration?.inbox.length === 1)
  const refs = m.snapshot!.tasks.find((task) => task.taskId === web)!.evidenceRefs
  expect(refs).toHaveLength(1)
  expect(inbox.collaboration?.inbox).toMatchObject([{ taskId: web, deviceId: id, refs }])

  const review = { type: 'publish' as const, taskId: web, action: 'review.requested' as const }
  expect((await member.command(review)).error).toBe('denied')
  await send(host, review)
  await send(host, { type: 'role', id, role: 'reviewer' })
  const reviewer = await until(
    member,
    (s) => s.role === 'reviewer' && !!s.collaboration && s.reviews?.length === 1
  )
  expect(scope(reviewer).sessionId).not.toBe(scope(m).sessionId)
  expect((await member.command({ ...grant, ...scope(reviewer) })).error).toBe('denied')
  await send(member, {
    type: 'publish',
    taskId: web,
    action: 'review.completed',
    reviewId: reviewer.reviews![0]!.reviewId
  })
  const complete = await until(host, (s) => s.recentEvents?.length === 4)
  expect(complete.recentEvents?.map((e) => e.action)).toEqual([
    'task.started',
    'task.started',
    'review.requested',
    'review.completed'
  ])
  return complete
}

it('relays Team v5 over outbound TLS, reauthenticates after loss and respects pause and removal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'relay-team-'))
  const host = profile(join(root, 'host'))
  const member = profile(join(root, 'member'))
  const trust = getCACertificates()
  const name = 'Private Studio 9462'
  const deviceName = 'Private Laptop 6489'
  const markers = [api, web, path, name, deviceName, 'review.completed', 'team.live']
  const addresses = new Set<string>()
  const devices = new Set<string>()
  const routes = new Set<string>()
  let leaked = false
  let requests = 0
  let frames = 0
  let port = 0
  function relay() {
    const server = createTeamRelay({
      key: Buffer.from(LOCAL_HTTPS_TEST_PRIVATE_KEY),
      cert: Buffer.from(LOCAL_HTTPS_TEST_CERTIFICATE),
      endpoint: `https://127.0.0.1:${port}`
    })
    server.prependListener('request', (req) => {
      if (req.url !== '/relay/v1/disconnect') {
        requests++
      }
      addresses.add(req.socket.remoteAddress!)
      devices.add(String(req.headers['x-team-device']))
      routes.add(req.url!)
      let body = ''
      req.on('data', (chunk: Buffer) => {
        body += chunk.toString()
      })
      req.on('end', () => {
        let visible = JSON.stringify([req.url, req.headers]) + body
        if (req.url === '/relay/v1/send' && req.complete) {
          frames++
          visible += Buffer.from(JSON.parse(body).data, 'base64').toString()
        }
        leaked ||= markers.some((value) => visible.includes(value))
      })
    })
    return server
  }
  let server = relay()
  async function start() {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    const bound = server.address()
    if (!bound || typeof bound === 'string') {
      throw new Error('No relay address')
    }
    port = bound.port
  }
  async function stop() {
    if (!server.listening) {
      return
    }
    const done = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await done
  }
  const listeners = () =>
    process.getActiveResourcesInfo().filter((name) => name === 'TCPServerWrap').length
  try {
    setDefaultCACertificates([LOCAL_HTTPS_TEST_CERTIFICATE])
    await start()
    const count = listeners()
    const relayEndpoint = `https://127.0.0.1:${port}`
    await send(host, { type: 'host', name, relayEndpoint })
    await until(host, (s) => s.mode === 'hosting' && s.relay?.status === 'online')
    const invite = (await send(host, { type: 'invite' })).invitation!
    expect(invite.startsWith('DCR1.')).toBe(true)
    markers.push(invite, readLanInvite(invite)!.secret)
    const pending = await send(member, { type: 'join', invite, deviceName, relayEndpoint })
    const id = pending.deviceId!
    await until(host, (s) => s.pending?.[0]?.id === id)
    expect((await send(member, { type: 'status' })).snapshot).toBeUndefined()
    await send(host, { type: 'approve', id, role: 'member' })
    await until(member, (s) => s.role === 'member' && s.collaboration?.peers.length === 1)
    expect(listeners()).toBe(count)
    expect(addresses).toEqual(new Set(['127.0.0.1']))
    expect(devices.size).toBe(2)

    const before = await collaborate(host, member, id)
    await stop()
    await until(member, (s) => s.mode === 'reconnecting' && !s.snapshot)
    await until(host, (s) => s.relay?.status === 'retrying')
    server = relay()
    await start()
    const restored = await until(
      member,
      (s) => s.role === 'reviewer' && s.recentEvents?.length === 4
    )
    expect(restored.recentEvents).toEqual(before.recentEvents)
    expect(restored.snapshot).toEqual(before.snapshot)

    await send(host, { type: 'stop' })
    await send(member, { type: 'stop' })
    await delay(400)
    const baseline = requests
    await delay(3000)
    expect(requests).toBe(baseline)
    await send(host, { type: 'resume' })
    await until(host, (s) => s.relay?.status === 'online')
    await send(member, { type: 'resume' })
    const resumed = await until(
      member,
      (s) => s.role === 'reviewer' && s.recentEvents?.length === 4
    )
    expect(resumed.recentEvents).toEqual(before.recentEvents)
    expect(resumed.snapshot).toEqual(before.snapshot)

    await send(host, { type: 'remove', id })
    await send(host, { type: 'publish', taskId: 'after-removal', action: 'task.started' })
    const revoked = await until(member, (s) => s.mode === 'disconnected' && s.error === 'denied')
    expect(revoked.snapshot).toBeUndefined()
    expect(revoked.collaboration).toBeUndefined()
    expect(routes).toEqual(
      new Set(
        ['challenge', 'register', 'connect', 'send', 'messages', 'ack', 'disconnect'].map(
          (name) => `/relay/v1/${name}`
        )
      )
    )
    expect(frames).toBeGreaterThan(10)
    expect(leaked).toBe(false)
  } finally {
    try {
      await Promise.all([member.close(), host.close()])
    } finally {
      setDefaultCACertificates(trust)
      await stop()
      rmSync(root, { recursive: true, force: true })
    }
  }
}, 120000)
