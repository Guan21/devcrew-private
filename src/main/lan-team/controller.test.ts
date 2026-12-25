import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  generateKeyPairSync,
  randomUUID
} from 'node:crypto'
import { expect, it, vi, afterEach } from 'vitest'
import { createLanController } from './controller'
import { readLanInvite, teamScope } from './protocol'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { parseLanCommand, type LanState } from '../../shared/lan-team'

const network = vi.hoisted(() => ({ available: true }))
vi.mock('./network', () => ({
  listLanAddresses: () => (network.available ? ['127.0.0.1'] : []),
  listLanOptions: () => ({ addresses: network.available ? ['127.0.0.1'] : [] }),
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
  network.available = true
  for (const close of cleanup.splice(0)) {
    await close()
  }
})
function profile() {
  const root = mkdtempSync(join(tmpdir(), 'lan-pilot-'))
  const dir = join(root, 'team')
  const key = randomBytes(32)
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString(plain: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const text = Buffer.concat([cipher.update(plain), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), text])
    },
    decryptString(ciphertext: Buffer) {
      const decipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
      decipher.setAuthTag(ciphertext.subarray(12, 28))
      return Buffer.concat([decipher.update(ciphertext.subarray(28)), decipher.final()]).toString()
    }
  }
  let service = createLanController(dir, storage)
  cleanup.unshift(async () => {
    await service.close()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    dir,
    get service() {
      return service
    },
    async restart() {
      await service.close()
      service = createLanController(dir, storage)
      await service.restore()
    }
  }
}
async function until(controller: Controller, test: (s: LanState) => boolean) {
  return vi.waitFor(
    async () => {
      const state = await controller.command({ type: 'status' })
      if (!test(state)) {
        throw new Error(`Waiting for ${state.mode} ${state.error ?? 'ok'}`)
      }
      return state
    },
    { timeout: 6500, interval: 50 }
  )
}
const hostRequest = { type: 'host', address: '127.0.0.1', name: 'Studio' } as const

it('stops an idle host when its selected interface disappears', async () => {
  const a = profile()
  expect((await a.service.command(hostRequest)).mode).toBe('hosting')
  network.available = false
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  network.available = true
  expect((await a.service.command({ type: 'invite' })).invitation).toBeUndefined()
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  expect((await a.service.command({ type: 'resume' })).mode).toBe('hosting')
})

it('does not start a listener, create an identity or trust arbitrary addresses on first use', async () => {
  const a = profile()
  await a.service.restore()
  expect(await a.service.command({ type: 'status' })).toMatchObject({ mode: 'idle' })
  expect(await a.service.command({ ...hostRequest, address: '0.0.0.0' })).toMatchObject({
    error: 'network'
  })
  expect(
    await a.service.command({ type: 'join', deviceName: 'A', invite: 'secret' })
  ).toMatchObject({ error: 'invalid' })
  expect(existsSync(a.dir)).toBe(false)
  for (const extra of [{ role: 'admin' }, { source: 'file' }, { deviceSecret: 'raw' }]) {
    expect(parseLanCommand({ ...hostRequest, ...extra })).toBeNull()
  }
  expect(
    parseLanCommand({ type: 'publish', taskId: 'test\nnew', action: 'task.started' })
  ).toBeNull()
  expect(
    parseLanCommand({ type: 'publish', taskId: 'test', action: 'review.completed' })
  ).toBeNull()
})

it('requires matching discovery, approval and fresh invitations across three isolated profiles', async () => {
  const a = profile(),
    b = profile(),
    c = profile()
  expect(await a.service.command(hostRequest)).toMatchObject({ mode: 'hosting' })
  const invite = await a.service.command({ type: 'invite' })
  const code = invite.invitation!
  const parsed = readLanInvite(code)!
  expect(parsed.offer.name).toBe('Studio')
  if (parsed.offer.relay) {
    throw new Error('Direct discovery produced a relay invitation')
  }
  const joinRequest = {
    type: 'join',
    deviceName: 'Laptop',
    invite: code,
    found: parsed.offer
  } as const
  expect(
    await b.service.command({ ...joinRequest, found: { ...parsed.offer, port: 1024 } })
  ).toMatchObject({ error: 'denied' })
  const waiting = await b.service.command(joinRequest)
  expect(waiting.mode).toBe('joining')
  expect(waiting.snapshot).toBeUndefined()
  const request = await until(a.service, (s) => s.pending?.length === 1)
  const id = request.pending![0]!.id
  expect(id).toBe(waiting.deviceId)
  await c.service.command({ ...joinRequest, deviceName: 'Uninvited' })
  await until(c.service, (s) => s.mode === 'idle' && s.error === 'denied')
  expect((await a.service.command({ type: 'approve', id, role: 'member' })).members).toHaveLength(1)
  await until(b.service, (s) => s.mode === 'connected' && s.role === 'member')
  expect(
    (await b.service.command({ type: 'publish', taskId: '准备', action: 'task.started' })).error
  ).toBeUndefined()
  await until(a.service, (s) => s.snapshot?.tasks[0]?.taskId === '准备')
  await until(b.service, (s) => s.snapshot?.tasks[0]?.taskId === '准备')
  expect(
    (await b.service.command({ type: 'publish', action: 'review.requested', taskId: '准备' })).error
  ).toBe('denied')
  await a.service.command({ type: 'publish', taskId: '准备', action: 'review.requested' })
  await a.service.command({ type: 'role', id, role: 'reviewer' })
  const review = await until(b.service, (s) => s.role === 'reviewer' && s.reviews?.length === 1)
  const reviewId = review.reviews![0]!.reviewId
  expect(
    (
      await b.service.command({
        type: 'publish',
        taskId: '准备',
        action: 'review.completed',
        reviewId
      })
    ).error
  ).toBeUndefined()
  const before = await until(a.service, (s) => s.snapshot?.tasks[0]?.reviews.completed === 1)
  expect(before.recentEvents?.map((event) => event.action)).toEqual([
    'task.started',
    'review.requested',
    'review.completed'
  ])
  const ids = before.recentEvents!.map((event) => event.eventId)
  expect(new Set(ids).size).toBe(3)
  expect(before.snapshot!.tasks[0].evidenceRefs).toEqual(ids.toSorted())
  await a.service.command({ type: 'stop' })
  const offline = await until(b.service, (s) => !s.snapshot && s.mode === 'reconnecting')
  expect(offline.recentEvents).toBeUndefined()
  await a.restart()
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  expect((await a.service.command({ type: 'resume' })).mode).toBe('hosting')
  const resumed = await until(b.service, (s) => s.snapshot?.tasks[0]?.reviews.completed === 1)
  await b.restart()
  const reopened = await until(b.service, (s) => s.role === 'reviewer' && s.mode === 'connected')
  for (const state of [resumed, reopened]) {
    expect(state.recentEvents).toEqual(before.recentEvents)
    expect(state.snapshot).toEqual(before.snapshot)
  }
  await a.service.command({ type: 'remove', id })
  await until(b.service, (s) => s.mode === 'disconnected' && s.error === 'denied' && !s.snapshot)
  await b.service.command({ type: 'leave' })
  await b.restart()
  expect((await b.service.command({ type: 'status' })).mode).toBe('idle')
  await a.service.command({ type: 'leave' })
  const fresh = await a.service.command(hostRequest)
  expect(fresh.snapshot?.summary.total).toBe(0)
  expect(fresh.members).toEqual([])
}, 30000)

it('records the approving host and role changes once, retaining history across host restart', async () => {
  const host = profile(),
    member = profile()
  const opened = await host.service.command(hostRequest)
  const invitation = (await host.service.command({ type: 'invite' })).invitation!
  const { deviceId: id } = await member.service.command({
    type: 'join',
    deviceName: 'Guest',
    invite: invitation
  })
  await until(host.service, (s) => s.pending?.[0]?.id === id)
  const approved = await host.service.command({ type: 'approve', id: id!, role: 'member' })
  expect(approved.members?.[0].lastSeenAt).toBeNull()
  const connected = await until(member.service, (s) => s.mode === 'connected')
  expect(connected).not.toHaveProperty('accessHistory')
  const seen = await until(host.service, (s) => s.members?.[0]?.online === true)
  expect(seen.members![0].lastSeenAt).toBeGreaterThan(0)
  await host.service.command({ type: 'role', id: id!, role: 'reviewer' })
  await until(member.service, (s) => s.role === 'reviewer')
  const prior = await host.service.command({ type: 'status' })
  expect(prior.accessHistory?.entries.map((e) => e.role)).toEqual(['reviewer', 'member'])
  await host.restart()
  const reviewer = await until(
    member.service,
    (s) => s.role === 'reviewer' && s.mode === 'connected'
  )
  expect(reviewer).not.toHaveProperty('accessHistory')
  const back = await host.service.command({ type: 'status' })
  expect(back.accessHistory).toEqual(prior.accessHistory)
  expect(back.members![0].lastSeenAt).toBeGreaterThanOrEqual(seen.members![0].lastSeenAt!)
  const removed = await host.service.command({ type: 'remove', id: id! })
  expect(removed.accessHistory).toEqual({
    projectId: opened.snapshot!.projectId,
    hasMore: false,
    entries: [null, 'reviewer', 'member'].map((role) => ({
      deviceId: id,
      operatorId: opened.deviceId,
      role,
      sequence: expect.any(Number),
      recordedAt: expect.any(Number)
    }))
  })
  const paused = await host.service.command({ type: 'stop' })
  expect(paused).not.toHaveProperty('accessHistory')
  expect((await host.service.command({ type: 'resume' })).accessHistory).toEqual(
    removed.accessHistory
  )
  const db = new DatabaseSync(join(host.dir, `${readLanInvite(invitation)!.offer.teamId}.sqlite`), {
    readOnly: true
  })
  try {
    const rows = db
      .prepare(
        'SELECT project_id, actor_id, client_id, action, granted_role FROM team_access_audit WHERE subject_client=? AND project_id IS NOT NULL ORDER BY sequence'
      )
      .all(id!)
    expect(rows).toEqual(
      ['member', 'reviewer', null].map((role) => ({
        project_id: opened.snapshot!.projectId,
        actor_id: `node-${opened.deviceId}`,
        client_id: opened.deviceId,
        action: role ? 'host_role' : 'host_revoke',
        granted_role: role
      }))
    )
    expect(JSON.stringify(rows)).not.toContain(invitation)
  } finally {
    db.close()
  }
})

it('switches independent LAN projects without sharing history or resuming a parked host', async () => {
  const a = profile(),
    b = profile()
  const first = await a.service.command(hostRequest)
  const one = (await a.service.command({ type: 'invite' })).invitation!
  const teamId = readLanInvite(one)!.offer.teamId
  expect((await a.service.command({ type: 'park', teamId })).error).toBe('denied')
  await a.service.command({ type: 'publish', taskId: 'first-only', action: 'task.started' })
  await a.service.command({ type: 'stop' })
  const parked = await a.service.command({ type: 'park', teamId })
  expect(parked.mode).toBe('idle')
  expect(parked.projects).toEqual([{ teamId, name: hostRequest.name, hosting: true }])
  expect(JSON.stringify(parked)).not.toMatch(/first-only|hostKey|publicKey|secret/)
  const second = await a.service.command({ ...hostRequest, name: 'Other' })
  expect(second.snapshot?.projectId).not.toBe(first.snapshot?.projectId)
  expect(second.snapshot?.tasks).toEqual([])
  const two = (await a.service.command({ type: 'invite' })).invitation!
  const secondId = readLanInvite(two)!.offer.teamId
  const pending = await b.service.command({ type: 'join', invite: two, deviceName: 'Test' })
  await until(a.service, (s) => s.pending?.[0]?.id === pending.deviceId)
  await a.service.command({ type: 'approve', id: pending.deviceId!, role: 'member' })
  await until(b.service, (s) => s.mode === 'connected')
  await b.service.command({ type: 'publish', taskId: 'second-only', action: 'task.started' })
  await until(a.service, (s) => s.snapshot?.tasks[0]?.taskId === 'second-only')
  expect((await a.service.command({ type: 'select', teamId })).error).toBe('denied')
  await a.service.command({ type: 'stop' })
  expect((await a.service.command({ type: 'park', teamId })).error).toBe('denied')
  await a.service.command({ type: 'park', teamId: secondId })
  await a.restart()
  const idle = await a.service.command({ type: 'status' })
  expect(idle.projects?.map((x) => x.teamId)).toEqual([teamId, secondId])
  const selected = await a.service.command({ type: 'select', teamId })
  expect(selected.mode).toBe('disconnected')
  expect(selected.snapshot).toBeUndefined()
  await a.restart()
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  const back = await a.service.command({ type: 'resume' })
  expect(back.snapshot?.projectId).toBe(first.snapshot?.projectId)
  expect(back.snapshot?.tasks.map((t) => t.taskId)).toEqual(['first-only'])
  expect(back.members).toEqual([])
  await a.service.command({ type: 'stop' })
  await a.service.command({ type: 'leave' })
  expect((await a.service.command({ type: 'select', teamId })).error).toBe('denied')
  await a.service.command({ type: 'select', teamId: secondId })
  const other = await a.service.command({ type: 'resume' })
  expect(other.snapshot?.tasks.map((t) => t.taskId)).toEqual(['second-only'])
  expect(other.members?.[0]?.id).toBe(pending.deviceId)
})

it('can return to another saved team if the active host loses its interface', async () => {
  const a = profile()
  const first = await a.service.command(hostRequest)
  const { pausedTeamId: teamId } = await a.service.command({ type: 'stop' })
  await a.service.command({ type: 'park', teamId: teamId! })
  await a.service.command({ ...hostRequest, name: 'Parted' })
  network.available = false
  expect((await a.service.command({ type: 'status' })).mode).toBe('disconnected')
  const paused = await a.service.command({ type: 'stop' })
  expect(paused.pausedTeamId).toBeTruthy()
  const saved = await a.service.command({ type: 'park', teamId: paused.pausedTeamId! })
  expect(saved.projects).toHaveLength(2)
  await a.service.command({ type: 'select', teamId: teamId! })
  network.available = true
  expect((await a.service.command({ type: 'resume' })).snapshot?.projectId).toBe(
    first.snapshot?.projectId
  )
})

it('pins pause, resume and forget to the selected team even when names match', async () => {
  const a = profile()
  const first = await a.service.command(hostRequest)
  const teamId = first.teamId!
  expect(teamId).toBeTruthy()
  await a.service.command({ type: 'stop', teamId })
  await a.service.command({ type: 'park', teamId })
  const second = await a.service.command(hostRequest)
  expect(second.name).toBe(first.name)
  expect(second.teamId).not.toBe(teamId)
  expect((await a.service.command({ type: 'stop', teamId })).error).toBe('denied')
  expect((await a.service.command({ type: 'status' })).mode).toBe('hosting')
  await a.service.command({ type: 'stop', teamId: second.teamId })
  for (const type of ['leave', 'resume'] as const) {
    expect((await a.service.command({ type, teamId })).error).toBe('denied')
  }
  expect((await a.service.command({ type: 'status' })).pausedTeamId).toBe(second.teamId)
})
it('rechecks a client membership revoked while its project was saved', async () => {
  const host = profile(),
    guest = profile()
  const first = await host.service.command(hostRequest)
  const invite = (await host.service.command({ type: 'invite' })).invitation!
  const joined = await guest.service.command({ type: 'join', deviceName: 'Guest', invite })
  await until(host.service, (s) => s.pending?.[0]?.id === joined.deviceId)
  await host.service.command({ type: 'approve', id: joined.deviceId!, role: 'member' })
  await until(guest.service, (s) => s.mode === 'connected')
  const id = readLanInvite(invite)!.offer.teamId
  await guest.service.command({ type: 'stop' })
  await guest.service.command({ type: 'park', teamId: id })
  await host.service.command({ type: 'remove', id: joined.deviceId! })
  const second = await guest.service.command(hostRequest)
  expect(second.snapshot?.projectId).not.toBe(first.snapshot?.projectId)
  const other = await guest.service.command({ type: 'stop' })
  await guest.service.command({ type: 'park', teamId: other.pausedTeamId! })
  await guest.restart()
  await guest.service.command({ type: 'select', teamId: id })
  expect((await guest.service.command({ type: 'status' })).snapshot).toBeUndefined()
  await guest.service.command({ type: 'resume', teamId: id })
  await until(
    guest.service,
    (s) => s.mode === 'disconnected' && s.error === 'denied' && !s.snapshot
  )
  expect(
    (await guest.service.command({ type: 'publish', taskId: 'denied', action: 'task.started' }))
      .error
  ).toBe('denied')
})

it('reconciles a removed device after the roster was saved but the audit transaction failed', async () => {
  const host = profile(),
    member = profile()
  const opened = await host.service.command(hostRequest)
  const invite = (await host.service.command({ type: 'invite' })).invitation!
  const { deviceId: id } = await member.service.command({
    type: 'join',
    deviceName: 'Old member',
    invite
  })
  await until(host.service, (s) => s.pending?.[0]?.id === id)
  await host.service.command({ type: 'approve', id: id!, role: 'member' })
  await until(member.service, (s) => s.mode === 'connected')
  const team = readLanInvite(invite)!.offer.teamId
  const db = new DatabaseSync(join(host.dir, `${team}.sqlite`))
  try {
    const access = () =>
      db
        .prepare(`
      SELECT m.active,r.role FROM team_members m JOIN team_project_roles r USING(actor_id,client_id)
      WHERE m.team_id=? AND r.project_id=? AND m.client_id=?
    `)
        .get(team, opened.snapshot!.projectId, id!)
    const revocations = () =>
      db
        .prepare(`
      SELECT actor_id,client_id FROM team_access_audit
      WHERE action='host_revoke' AND project_id=? AND subject_client=?
    `)
        .all(opened.snapshot!.projectId, id!)
    db.exec(`CREATE TRIGGER fail_remove BEFORE INSERT ON team_access_audit
      WHEN NEW.action='host_revoke' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END;`)
    expect((await host.service.command({ type: 'remove', id: id! })).error).toBe('storage')
    expect(access()).toEqual({ active: 1, role: 'member' })
    expect(revocations()).toEqual([])
    await host.restart()
    expect((await host.service.command({ type: 'status' })).mode).toBe('disconnected')
    db.exec('DROP TRIGGER fail_remove')
    await host.restart()
    expect(await host.service.command({ type: 'status' })).toMatchObject({
      mode: 'hosting',
      members: []
    })
    expect(access()).toEqual({ active: 0, role: null })
    await host.restart()
    expect(revocations()).toEqual([
      { actor_id: `node-${opened.deviceId}`, client_id: opened.deviceId }
    ])
  } finally {
    db.close()
  }
})

it.each(['disabled', 'demoted', 'revoked'] as const)(
  'cannot restore a %s host from the pairing alone',
  async (mode) => {
    const host = profile()
    const opened = await host.service.command(hostRequest)
    const invite = await host.service.command({ type: 'invite' })
    const { offer } = readLanInvite(invite.invitation!)!
    const scope = teamScope(offer)
    const who = { actorId: `node-${opened.deviceId}`, clientId: opened.deviceId! }
    await host.service.close()
    const other = openOfflineTeamProjectJournal(join(host.dir, `${offer.teamId}.sqlite`))
    try {
      if (mode === 'disabled') {
        other.setTeamMember(scope, who, false)
      } else {
        other.setProjectRole(scope, who, mode === 'demoted' ? 'member' : null)
      }
      const prior = other.describeMembership(scope.projectId, who)
      await host.restart()
      const state = await host.service.command({ type: 'status' })
      expect(state.mode).toBe('disconnected')
      expect(state.accessHistory).toBeUndefined()
      expect(other.describeMembership(scope.projectId, who)).toEqual(prior)
      other.setTeamMember(scope, who, true)
      other.setProjectRole(scope, who, 'tech-lead')
      expect((await host.service.command({ type: 'resume' })).mode).toBe('hosting')
    } finally {
      other.close()
    }
  }
)

it('enforces externally restricted project roles when a paired device reconnects', async () => {
  const host = profile(),
    client = profile()
  await host.service.command(hostRequest)
  const invite = (await host.service.command({ type: 'invite' })).invitation!
  const { offer } = readLanInvite(invite)!
  const scope = teamScope(offer)
  const joined = await client.service.command({ type: 'join', deviceName: 'Paired', invite })
  const id = joined.deviceId!
  const subject = { actorId: `node-${id}`, clientId: id }
  await until(host.service, (s) => s.pending?.[0]?.id === id)
  await host.service.command({ type: 'approve', id, role: 'member' })
  await until(client.service, (s) => s.role === 'member')
  const policy = openOfflineTeamProjectJournal(join(host.dir, `${offer.teamId}.sqlite`))
  try {
    policy.setProjectRole(scope, subject, 'reviewer')
    await host.restart()
    await until(client.service, (s) => s.role === 'reviewer' && s.mode === 'connected')
    expect(
      (
        await client.service.command({
          type: 'publish',
          taskId: 'forbidden',
          action: 'task.started'
        })
      ).error
    ).toBe('denied')
    const state = await host.service.command({ type: 'status' })
    expect(state.members?.[0]).toMatchObject({ role: 'reviewer', roleManaged: true })
    expect((await host.service.command({ type: 'role', id, role: 'tech-lead' })).error).toBe(
      'denied'
    )
    policy.setProjectRole(scope, subject, null)
    await until(
      client.service,
      (s) => s.error === 'denied' && s.mode === 'disconnected' && !s.snapshot
    )
    await host.restart()
    const restored = await host.service.command({ type: 'status' })
    expect(restored.mode).toBe('hosting')
    expect(restored.members?.[0]).toMatchObject({ projectRestricted: true, online: false })
    expect(restored.snapshot?.tasks).toEqual([])
    expect(restored.accessHistory).toEqual(state.accessHistory)
    expect((await host.service.command({ type: 'role', id, role: 'member' })).error).toBe('denied')
    expect(policy.describeMembership(scope.projectId, subject)).toBeNull()
    expect((await host.service.command({ type: 'remove', id })).members).toEqual([])
  } finally {
    policy.close()
  }
}, 30000)

it('rejects an expired or unapproved relay invitation before device initialization', async () => {
  const a = profile()
  const endpoint = 'https://company.test'
  const host = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64')
  const offer = {
    name: 'Team',
    teamId: randomUUID(),
    hostKey: randomBytes(32).toString('base64'),
    relay: { endpoint, host }
  }
  const body = Buffer.from(
    JSON.stringify({ offer, expiresAt: Date.now() - 1, secret: randomBytes(24).toString('hex') })
  ).toString('base64url')
  const command = {
    type: 'join',
    deviceName: 'A',
    invite: `DCR1.${body}`,
    relayEndpoint: endpoint
  } as const
  expect((await a.service.command({ ...command, relayEndpoint: 'https://other.test' })).error).toBe(
    'denied'
  )
  expect(await a.service.command(command)).toMatchObject({
    mode: 'idle',
    error: 'expired',
    relay: { endpoint, diagnostic: 'expired' }
  })
  expect(existsSync(a.dir)).toBe(false)
})
