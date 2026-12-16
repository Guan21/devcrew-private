import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanRole, LanState } from '../../shared/lan-team'
import { createLanController } from './controller'

vi.mock('./network', () => ({
  listLanAddresses: () => ['127.0.0.1'],
  listLanOptions: () => ({ addresses: ['127.0.0.1'] }),
  isOnLan: (address: string) => address === '127.0.0.1',
  advertiseTeam: async () => {},
  discoverTeams: async () => []
}))
vi.mock('../../shared/remote-pairing-address', () => ({
  classifyRemotePairingHostname: (host: string) => (host === '127.0.0.1' ? 'lan' : 'public')
}))

type Controller = ReturnType<typeof createLanController>
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) {
    await close()
  }
})

function profile() {
  const root = mkdtempSync(join(tmpdir(), 'lan-collaboration-'))
  const keyring = new Map<string, string>()
  const service = createLanController(join(root, 'team'), {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const key = randomUUID()
      keyring.set(key, value)
      return Buffer.from(key)
    },
    decryptString(data) {
      return keyring.get(data.toString())!
    }
  })
  cleanup.unshift(async () => {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  return service
}

async function send(device: Controller, command: LanCommand) {
  const result = await device.command(command)
  expect(result.error).toBeUndefined()
  return result
}

async function rejected(device: Controller, command: LanCommand) {
  const { error } = await device.command(command)
  expect(['invalid', 'denied', 'conflict']).toContain(error)
}

function until(device: Controller, check: (s: LanState) => boolean) {
  return vi.waitFor(
    async () => {
      const state = await device.command({ type: 'status' })
      expect(check(state)).toBe(true)
      return state
    },
    { timeout: 10000, interval: 50 }
  )
}

async function createTeam() {
  const host = profile()
  const opened = await send(host, { type: 'host', address: '127.0.0.1', name: 'Lab' })
  expect(opened.mode).toBe('hosting')
  expect(opened.collaboration?.sessionId).toBeTruthy()
  for (const taskId of ['api', 'client']) {
    await send(host, { type: 'publish', taskId, action: 'task.started' })
  }
  return host
}

async function joinTeam(host: Controller, role: LanRole) {
  const device = profile()
  const { invitation } = await send(host, { type: 'invite' })
  const pending = await send(device, { type: 'join', deviceName: 'Laptop', invite: invitation! })
  expect(pending.collaboration).toBeUndefined()
  const id = pending.deviceId!
  await until(host, (s) => s.pending?.[0]?.id === id)
  await send(host, { type: 'approve', id, role })
  await until(device, (s) => s.role === role && s.snapshot?.tasks.length === 2)
  return device
}

function scope(state: LanState) {
  return { teamId: state.teamId!, sessionId: state.collaboration!.sessionId }
}

function share(state: LanState, taskId = 'api') {
  return {
    type: 'share' as const,
    ...scope(state),
    shareId: randomUUID(),
    taskId,
    agent: 'codex' as const,
    phase: 'running' as const,
    paths: ['src/api.ts']
  }
}

function handoff(sender: LanState, recipient: LanState) {
  return {
    type: 'handoff' as const,
    ...scope(sender),
    recipientId: recipient.deviceId!,
    taskId: 'api',
    targetAgent: 'claude' as const,
    intent: 'review' as const
  }
}

it('keeps two devices on the same path distinct and sends task evidence only to the chosen reviewer', async () => {
  const host = await createTeam()
  const member = await joinTeam(host, 'member')
  const reviewer = await joinTeam(host, 'reviewer')
  const ready = (s: LanState) => s.collaboration?.peers.length === 2
  const h = await until(host, ready)
  const m = await until(member, ready)
  const r = await until(reviewer, ready)
  for (const s of [h, m, r]) {
    expect(s.collaboration!.peers).not.toContain(s.deviceId)
    expect(s.collaboration!.activity).toEqual([])
    expect(s.collaboration!.inbox).toEqual([])
  }
  const ownerShare = share(h)
  const memberShare = share(m, 'client')
  await send(host, ownerShare)
  await send(member, memberShare)
  const observed = await until(reviewer, (s) => s.collaboration?.activity.length === 2)
  expect(observed.collaboration!.activity).toEqual(
    expect.arrayContaining([
      {
        deviceId: h.deviceId,
        taskId: 'api',
        agent: 'codex',
        phase: 'running',
        paths: ['src/api.ts']
      },
      {
        deviceId: m.deviceId,
        taskId: 'client',
        agent: 'codex',
        phase: 'running',
        paths: ['src/api.ts']
      }
    ])
  )
  await send(member, { ...memberShare, type: 'sync', phase: 'succeeded' })
  await until(
    reviewer,
    (s) =>
      s.collaboration?.activity.some(
        (a) => a.deviceId === m.deviceId && a.phase === 'succeeded'
      ) === true
  )
  await send(member, { type: 'unshare', ...scope(m), shareId: memberShare.shareId })
  await until(
    reviewer,
    (s) =>
      s.collaboration?.activity.length === 1 && s.collaboration.activity[0]?.deviceId === h.deviceId
  )

  await send(member, handoff(m, r))
  const inbox = (await until(reviewer, (s) => s.collaboration?.inbox.length === 1)).collaboration!
    .inbox
  const refs = h.snapshot!.tasks.find((t) => t.taskId === 'api')!.evidenceRefs
  expect(refs).toHaveLength(1)
  expect(inbox[0]).toMatchObject({
    deviceId: m.deviceId,
    taskId: 'api',
    targetAgent: 'claude',
    intent: 'review',
    refs
  })
  for (const device of [host, member]) {
    const current = await send(device, { type: 'status' })
    expect(current.collaboration!.inbox).toEqual([])
    expect(current.snapshot).toEqual(h.snapshot)
  }
  await send(reviewer, { type: 'dismissHandoff', ...scope(r), handoffId: inbox[0]!.id })
  await until(reviewer, (s) => s.collaboration?.inbox.length === 0)
}, 60000)

it('refuses unknown tasks, stale share IDs, wrong scopes and sends from a reviewer', async () => {
  const host = await createTeam()
  const client = await joinTeam(host, 'reviewer')
  const h = await until(host, (s) => s.collaboration?.peers.length === 1)
  const r = await until(client, (s) => s.collaboration?.peers.length === 1)
  const grant = share(h)
  const transfer = handoff(h, r)
  for (const command of [share(r), handoff(r, h)]) {
    await rejected(client, command)
  }
  for (const command of [
    share(h, 'unknown'),
    { ...transfer, taskId: 'unknown' },
    { ...grant, teamId: randomUUID() },
    { ...transfer, sessionId: randomUUID() },
    { ...transfer, recipientId: h.deviceId! }
  ]) {
    await rejected(host, command)
  }
  await send(host, grant)
  await rejected(host, { ...grant, type: 'sync', shareId: randomUUID(), phase: 'succeeded' })
  const received = await until(client, (s) => s.collaboration?.activity.length === 1)
  expect(received.collaboration!.inbox).toEqual([])
  expect(received.collaboration!.activity[0]!.phase).toBe('running')
  await send(host, { type: 'unshare', ...scope(h), shareId: grant.shareId })
  await rejected(host, { ...grant, type: 'sync' })
  await until(client, (s) => s.collaboration?.activity.length === 0)
})

it('requires a valid share and constrains later updates to the approved task, agent and paths', async () => {
  const host = await createTeam()
  const member = await joinTeam(host, 'member')
  const h = await until(host, (s) => s.collaboration?.peers.length === 1)
  const m = await until(member, (s) => s.collaboration?.peers.length === 1)
  const grant = { ...share(m), paths: ['src/api.ts', 'src/task.ts'] }
  const transfer = handoff(m, h)
  for (const path of [
    '../x',
    'src/../x',
    '/absolute',
    'C:/Users/file',
    'src\\file',
    '.env',
    'src/.git/config',
    'secrets/key.pem'
  ]) {
    expect((await member.command({ ...grant, paths: [path] })).error).toBe('invalid')
  }
  const forged = [
    { ...grant, deviceId: h.deviceId },
    { ...transfer, deviceId: h.deviceId },
    { ...transfer, refs: [randomUUID()] },
    { ...transfer, note: 'unexpected' }
  ]
  for (const command of forged) {
    expect((await member.command(command)).error).toBe('invalid')
  }
  const sync = { ...grant, type: 'sync' as const, phase: 'starting' as const }
  await rejected(member, sync)
  await send(member, grant)
  await until(host, (s) => s.collaboration?.activity[0]?.paths.length === 2)
  await rejected(member, { ...sync, paths: ['src/extra.ts'] })
  await rejected(member, { ...sync, agent: 'claude' })
  await rejected(member, { ...sync, taskId: 'client' })
  const unchanged = await send(host, { type: 'status' })
  expect(unchanged.collaboration!.activity).toMatchObject([
    { taskId: 'api', deviceId: m.deviceId, phase: 'running', agent: 'codex', paths: grant.paths }
  ])
  expect(unchanged.collaboration!.inbox).toEqual([])
  await send(member, { ...sync, phase: 'unverifiable', paths: ['src/task.ts'] })
  const narrowed = await until(host, (s) => s.collaboration?.activity[0]?.phase === 'unverifiable')
  expect(narrowed.collaboration!.activity[0]!.paths).toEqual(['src/task.ts'])
  expect(narrowed.snapshot).toEqual(h.snapshot)
  await send(member, { ...sync, phase: 'running' })
  await until(host, (s) => s.collaboration?.activity[0]?.paths.length === 2)
})

it('retires old collaboration state and session IDs on role change, reconnect and revocation', async () => {
  const host = await createTeam()
  const client = await joinTeam(host, 'tech-lead')
  const h = await until(host, (s) => s.collaboration?.peers.length === 1)
  const lead = await until(client, (s) => s.collaboration?.peers.length === 1)
  const id = lead.deviceId!
  const old = share(lead)
  await send(client, old)
  await send(client, handoff(lead, h))
  await until(
    host,
    (s) => s.collaboration?.inbox.length === 1 && s.collaboration.activity.length === 1
  )
  await send(host, { type: 'role', id, role: 'reviewer' })
  const reviewer = await until(
    client,
    (s) => s.role === 'reviewer' && s.collaboration?.peers.length === 1
  )
  expect(scope(reviewer).sessionId).not.toBe(old.sessionId)
  await until(
    host,
    (s) => s.collaboration?.inbox.length === 0 && s.collaboration.activity.length === 0
  )
  await rejected(client, { ...old, type: 'sync' })
  await send(host, handoff(h, reviewer))
  await until(client, (s) => s.collaboration?.inbox.length === 1)
  await send(host, { type: 'stop', teamId: h.teamId! })
  const offline = await until(client, (s) => s.mode === 'reconnecting')
  expect(offline.collaboration).toBeUndefined()
  await send(host, { type: 'resume', teamId: h.teamId! })
  const restored = await until(
    client,
    (s) => s.collaboration?.peers.length === 1 && s.snapshot?.tasks.length === 2
  )
  expect(scope(restored).sessionId).not.toBe(scope(reviewer).sessionId)
  expect(restored.collaboration).toMatchObject({ activity: [], inbox: [] })
  await rejected(host, handoff(h, restored))
  const fresh = await send(host, { type: 'status' })
  await send(host, handoff(fresh, restored))
  await until(client, (s) => s.collaboration?.inbox.length === 1)
  await send(host, { type: 'remove', id })
  const revoked = await until(client, (s) => s.mode === 'disconnected' && s.error === 'denied')
  expect(revoked.collaboration).toBeUndefined()
  expect(revoked.snapshot).toBeUndefined()
  await rejected(client, handoff(restored, fresh))
  await until(host, (s) => s.collaboration?.peers.length === 0)
}, 60000)
