import { setTimeout as wait } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanCommand, LanState } from '../../shared/lan-team'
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
const directories = new WeakMap<Controller, string>()
const cleanup: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0)) {
    await close()
  }
})

function profile() {
  const directory = mkdtempSync(join(tmpdir(), 'lan-overlap-'))
  const keyring = new Map<string, string>()
  const controller = createLanController(join(directory, 'team'), {
    isEncryptionAvailable: () => true,
    encryptString(value) {
      const key = randomUUID()
      keyring.set(key, value)
      return Buffer.from(key)
    },
    decryptString(bytes) {
      return keyring.get(bytes.toString())!
    }
  })
  directories.set(controller, join(directory, 'team'))
  cleanup.unshift(async () => {
    await controller.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return controller
}

async function send(controller: Controller, command: LanCommand) {
  const state = await controller.command(command)
  expect(state.error).toBeUndefined()
  return state
}

async function reject(controller: Controller, command: LanCommand) {
  expect(['invalid', 'denied', 'conflict']).toContain((await controller.command(command)).error)
}

function until(controller: Controller, matches: (state: LanState) => boolean) {
  return vi.waitFor(
    async () => {
      const state = await controller.command({ type: 'status' })
      expect(matches(state)).toBe(true)
      return state
    },
    { timeout: 12000, interval: 50 }
  )
}

function scope(state: LanState) {
  return { teamId: state.teamId!, sessionId: state.collaboration!.sessionId }
}

const hostCommand = { type: 'host', name: 'Team', address: '127.0.0.1' } as const
const path = 'src/contracts/queue.ts'

async function pair() {
  const host = profile()
  const member = profile()
  await send(host, hostCommand)
  const { invitation } = await send(host, { type: 'invite' })
  const { deviceId } = await send(member, {
    type: 'join',
    deviceName: 'Laptop',
    invite: invitation!
  })
  await until(host, (s) => s.pending?.[0]?.id === deviceId)
  await send(host, { type: 'approve', id: deviceId!, role: 'member' })
  await until(member, (s) => s.mode === 'connected' && s.collaboration?.peers.length === 1)
  await send(host, { type: 'publish', taskId: 'api', action: 'task.started' })
  await send(member, { type: 'publish', taskId: 'web', action: 'task.started' })
  const h = await until(host, (s) => s.snapshot?.tasks.length === 2)
  const m = await until(member, (s) => s.snapshot?.tasks.length === 2)
  const first = {
    type: 'share' as const,
    ...scope(h),
    shareId: randomUUID(),
    taskId: 'api',
    agent: 'codex' as const,
    phase: 'running' as const,
    paths: [path]
  }
  const second = {
    ...first,
    ...scope(m),
    shareId: randomUUID(),
    taskId: 'web',
    agent: 'claude' as const
  }
  await send(host, first)
  await send(member, second)
  const opened = await until(host, (s) => s.collaboration?.activity.length === 2)
  expect(opened.collaboration?.overlaps).toHaveLength(1)
  const warning = opened.collaboration!.overlaps![0]!
  expect(warning).toMatchObject({ path, status: 'open', revision: 0 })
  expect(warning.participants).toHaveLength(2)
  expect(warning.participants).toEqual(
    expect.arrayContaining([
      { deviceId: h.deviceId, taskId: 'api' },
      { deviceId: m.deviceId, taskId: 'web' }
    ])
  )
  const received = await until(member, (s) => s.collaboration?.overlaps?.[0]?.id === warning.id)
  expect(received.collaboration?.overlaps).toEqual([warning])
  expect(received).not.toHaveProperty('overlapHistory')
  const decision = {
    type: 'decideOverlap' as const,
    ...scope(h),
    warningId: warning.id,
    path,
    revision: 0,
    decision: 'acknowledged' as const
  }
  return { host, member, h, m, first, second, decision }
}

it('delivers cross-path impacts and atomically journals the first host decision without paths', async () => {
  const { host, member, h, m, first } = await pair()
  await send(host, {
    type: 'setOwner',
    ...scope(h),
    taskId: 'web',
    deviceId: m.deviceId!,
    revision: 0
  })
  await send(host, {
    type: 'setDependency',
    ...scope(h),
    taskId: 'web',
    dependsOn: 'api',
    action: 'link',
    revision: 0
  })
  const paths = ['api/login.ts', 'src/auth.types.ts', 'db/schema.sql', 'package.json']
  const update = { ...first, shareId: randomUUID(), paths }
  const state = await send(host, update)
  const rows = state.collaboration!.impacts!
  expect(rows.map((r) => r.kind).sort()).toEqual(['api', 'package', 'schema', 'type'])
  const api = rows.find((row) => row.kind === 'api')!
  expect(api).toMatchObject({
    sourceTaskId: 'api',
    taskId: 'web',
    ownerId: m.deviceId,
    basis: 'dependency',
    status: 'open'
  })
  await until(member, (s) => s.collaboration?.impacts?.some((row) => row.id === api.id) === true)
  const decision = {
    type: 'decideOverlap',
    ...scope(h),
    warningId: api.id,
    path: api.path,
    revision: 0,
    decision: 'dismissed'
  } as const
  await reject(member, { ...decision, ...scope(m) })
  const db = new DatabaseSync(join(directories.get(host)!, `${h.teamId}.sqlite`))
  try {
    db.exec(
      "CREATE TRIGGER fail_observation BEFORE INSERT ON team_observations BEGIN SELECT RAISE(ABORT,'test'); END"
    )
    await reject(host, decision)
    expect((await send(host, { type: 'status' })).overlapHistory?.entries).toEqual([])
    db.exec('DROP TRIGGER fail_observation')
    await send(host, decision)
    await send(host, decision)
    await until(
      member,
      (s) =>
        s.collaboration?.impacts?.some((row) => row.id === api.id && row.status === 'dismissed') ===
        true
    )
    await send(host, { ...decision, revision: 1, decision: 'reopened' })
    const entries = db.prepare('SELECT event_json FROM team_observations').all()
    expect(entries).toHaveLength(1)
    const raw = String(entries[0]!.event_json)
    expect(raw).not.toContain(api.path)
    expect(JSON.parse(raw)).toMatchObject({
      eventType: 'DEPENDENCY_IMPACT',
      correlationId: api.id,
      payload: { ownerId: m.deviceId, kind: 'api', basis: 'dependency' }
    })
  } finally {
    db.close()
  }
  await send(host, {
    type: 'setOwner',
    ...scope(h),
    taskId: 'web',
    deviceId: h.deviceId!,
    revision: 1
  })
  await until(member, (s) => s.collaboration?.impacts?.length === 0)
  await reject(host, { ...decision, revision: 2 })
  await send(host, { type: 'unshare', ...scope(h), shareId: update.shareId })
  expect((await send(host, { type: 'status' })).collaboration?.impacts).toEqual([])
}, 60000)

it('replays confirmed reports after reconnect and denies stale, conflicting and unscoped writes', async () => {
  const { host, member, h, m } = await pair()
  const report = {
    type: 'report',
    ...scope(m),
    taskId: 'web',
    eventId: randomUUID(),
    eventType: 'TEST_RESULT',
    producer: 'ci',
    observedAt: new Date().toISOString()
  } as const
  await reject(member, { ...report, taskId: 'unknown' })
  await send(member, report)
  await send(member, report)
  await reject(member, { ...report, eventType: 'PLAN_CHANGED' })
  const saved = await until(host, (s) => s.collaboration?.reports?.length === 1)
  expect(saved.collaboration!.reports![0]).toMatchObject({
    deviceId: m.deviceId,
    eventId: report.eventId,
    taskId: 'web',
    producer: 'ci'
  })
  await send(host, { type: 'stop', teamId: h.teamId! })
  await until(member, (s) => s.mode === 'reconnecting')
  await send(host, { type: 'resume', teamId: h.teamId! })
  const resumed = await until(member, (s) => s.collaboration?.reports?.length === 1)
  expect(resumed.collaboration!.reports).toEqual(saved.collaboration!.reports)
  expect(resumed.snapshot).toEqual(h.snapshot)
  await reject(member, report)
  await send(member, { ...report, ...scope(resumed) })
  expect((await send(host, { type: 'status' })).collaboration?.reports).toEqual(
    saved.collaboration!.reports
  )
}, 60000)

it('permits the current host only and rejects stale or mismatched overlap decisions', async () => {
  const { host, member, h, m, decision } = await pair()
  await reject(member, { ...decision, ...scope(m) })
  await reject(host, { ...decision, teamId: randomUUID() })
  await reject(host, { ...decision, sessionId: randomUUID() })
  await reject(host, { ...decision, warningId: randomUUID() })
  await reject(host, { ...decision, path: 'src/unrelated.ts' })
  await reject(host, { ...decision, revision: 1 })
  const forged = { ...decision, operatorId: m.deviceId, taskIds: ['web'] }
  await reject(host, forged)
  expect((await send(host, { type: 'status' })).overlapHistory?.entries).toEqual([])
  const accepted = await send(host, decision)
  const item = accepted.collaboration!.overlaps![0]!
  expect(item).toMatchObject({
    id: decision.warningId,
    status: 'acknowledged',
    revision: 1,
    operatorId: h.deviceId
  })
  const peer = await until(member, (s) => s.collaboration?.overlaps?.[0]?.revision === 1)
  expect(peer.collaboration?.overlaps).toEqual([item])
  expect(peer).not.toHaveProperty('overlapHistory')
  await reject(host, { ...decision, decision: 'dismissed' })
  const result = await send(host, { type: 'status' })
  expect(result.overlapHistory?.entries).toHaveLength(1)
  expect(result.snapshot).toEqual(h.snapshot)
}, 60000)

it('preserves decisions on renewal, retires the old warning and does not block work', async () => {
  const { host, member, m, second, decision } = await pair()
  await send(host, decision)
  await send(member, { ...second, type: 'sync', phase: 'succeeded' })
  const renewed = await until(
    host,
    (s) =>
      !!s.collaboration?.activity.some((a) => a.deviceId === m.deviceId && a.phase === 'succeeded')
  )
  expect(renewed.collaboration?.overlaps?.[0]).toMatchObject({
    id: decision.warningId,
    revision: 1,
    status: 'acknowledged'
  })
  await send(host, { ...decision, revision: 1, decision: 'dismissed' })
  await until(member, (s) => s.collaboration?.overlaps?.[0]?.status === 'dismissed')
  await send(host, { ...decision, revision: 2, decision: 'reopened' })
  await until(
    member,
    (s) =>
      s.collaboration?.overlaps?.[0]?.status === 'open' &&
      s.collaboration.overlaps[0]?.revision === 3
  )
  await send(member, { type: 'publish', taskId: 'web', action: 'task.completed' })
  await until(
    host,
    (s) => s.snapshot?.tasks.find((t) => t.taskId === 'web')?.lifecycle === 'completed'
  )
  await send(member, { type: 'unshare', ...scope(m), shareId: second.shareId })
  await until(host, (s) => s.collaboration?.overlaps?.length === 0)
  await send(member, { ...second, shareId: randomUUID() })
  const next = await until(host, (s) => s.collaboration?.overlaps?.length === 1)
  expect(next.collaboration!.overlaps![0]).toMatchObject({ status: 'open', revision: 0 })
  expect(next.collaboration!.overlaps![0].id).not.toBe(decision.warningId)
  await reject(host, { ...decision, revision: 3 })
  expect(
    (await send(host, { type: 'status' })).overlapHistory?.entries.map((e) => e.decision)
  ).toEqual(['reopened', 'dismissed', 'acknowledged'])
}, 60000)

it('keeps only the host audit across disconnect and team switches, never the raw path or live warning', async () => {
  const { host, member, h, decision } = await pair()
  const { overlapHistory: history } = await send(host, decision)
  expect(history).toEqual({
    projectId: h.snapshot!.projectId,
    hasMore: false,
    entries: [
      {
        sequence: expect.any(Number),
        warningId: decision.warningId,
        revision: 1,
        decision: 'acknowledged',
        operatorId: h.deviceId,
        recordedAt: expect.any(Number),
        taskIds: ['api', 'web']
      }
    ]
  })
  const teamId = h.teamId!
  const paused = await send(host, { type: 'stop', teamId })
  expect(paused).not.toHaveProperty('overlapHistory')
  const file = join(directories.get(host)!, `${teamId}.sqlite`)
  const bytes = readFileSync(file)
  expect(bytes.includes(Buffer.from(decision.warningId))).toBe(true)
  expect(bytes.includes(Buffer.from(path))).toBe(false)
  const offline = await until(member, (s) => s.mode === 'reconnecting')
  expect(offline.collaboration).toBeUndefined()
  expect(offline).not.toHaveProperty('overlapHistory')
  await send(host, { type: 'park', teamId })
  const other = await send(host, hostCommand)
  expect(other.snapshot?.projectId).not.toBe(h.snapshot?.projectId)
  expect(other.overlapHistory).toEqual({
    projectId: other.snapshot!.projectId,
    entries: [],
    hasMore: false
  })
  await reject(host, { ...decision, ...scope(other) })
  await send(host, { type: 'stop', teamId: other.teamId! })
  await send(host, { type: 'park', teamId: other.teamId! })
  await send(host, { type: 'select', teamId })
  const restored = await send(host, { type: 'resume', teamId })
  expect(restored.overlapHistory).toEqual(history)
  expect(restored.collaboration?.overlaps).toEqual([])
  expect(JSON.stringify(restored)).not.toContain(path)
  await reject(host, decision)
  const fresh = await until(
    member,
    (s) => s.mode === 'connected' && s.collaboration?.peers.length === 1
  )
  expect(fresh.collaboration?.overlaps).toEqual([])
  expect(fresh).not.toHaveProperty('overlapHistory')
}, 60000)

it('rejects an expired live warning even if the dialog was opened before the share timed out', async () => {
  const now = Date.now
  let elapsed = 0
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now() + elapsed)
  try {
    const { host, member, decision } = await pair()
    elapsed = 46000
    await reject(host, decision)
    const current = await send(host, { type: 'status' })
    expect(current.collaboration?.overlaps).toEqual([])
    expect(current.overlapHistory?.entries).toEqual([])
    await until(member, (s) => s.collaboration?.overlaps?.length === 0)
  } finally {
    clock.mockRestore()
  }
}, 60000)

it('never reuses a decision for a new grant with an identical share ID and task', async () => {
  const { host, member, h, first, decision } = await pair()
  const sameTask = { ...first, taskId: 'web' }
  const state = await send(host, sameTask)
  const id = state.collaboration!.overlaps![0]!.id
  expect(id).not.toBe(decision.warningId)
  const ack = { ...decision, warningId: id }
  const receipt = (await send(host, ack)).overlapHistory
  expect(receipt?.entries[0]?.taskIds).toEqual(['web'])
  expect((await send(host, ack)).overlapHistory).toEqual(receipt)
  await send(host, { type: 'unshare', ...scope(h), shareId: first.shareId })
  await until(member, (s) => s.collaboration?.overlaps?.length === 0)
  const next = (await send(host, sameTask)).collaboration!.overlaps![0]!
  expect(next.id).not.toBe(id)
  expect(next.status).toBe('open')
  await reject(host, ack)
  expect((await send(host, { type: 'status' })).overlapHistory).toEqual(receipt)
}, 60000)

it('shares explicit prerequisites without changing task evidence and rejects stale writes across reconnect', async () => {
  const { host, member, h, m, decision } = await pair()
  const edge = { taskId: 'web', dependsOn: 'api' }
  const link = { ...scope(h), ...edge, type: 'setDependency', revision: 0, action: 'link' } as const
  expect(h.collaboration?.dependencies).toEqual({ revision: 0, links: [] })
  await reject(member, { ...link, ...scope(m) })
  await reject(host, { ...link, teamId: randomUUID() })
  await reject(host, { ...link, dependsOn: 'absent' })
  const saved = await send(host, link)
  expect(saved.dependencyHistory?.entries).toMatchObject([
    { ...edge, revision: 1, action: 'link', operatorId: h.deviceId }
  ])
  expect((await send(host, link)).dependencyHistory).toEqual(saved.dependencyHistory)
  const guest = await until(member, (s) => s.collaboration?.dependencies?.revision === 1)
  expect(guest.collaboration?.dependencies?.links).toEqual([edge])
  expect(guest.snapshot).toEqual(m.snapshot)
  expect(guest.recentEvents).toEqual(m.recentEvents)
  expect(guest).not.toHaveProperty('dependencyHistory')
  await reject(host, { ...link, taskId: 'api', dependsOn: 'web', revision: 1 })
  await send(host, decision)
  expect((await send(host, { type: 'status' })).collaboration?.dependencies).toEqual({
    revision: 1,
    links: [edge]
  })
  const teamId = link.teamId
  const paused = await send(host, { type: 'stop', teamId })
  expect(paused).not.toHaveProperty('dependencyHistory')
  const offline = await until(member, (s) => s.mode === 'reconnecting')
  expect(offline.collaboration).toBeUndefined()
  const resumed = await send(host, { type: 'resume', teamId })
  expect(resumed.dependencyHistory).toEqual(saved.dependencyHistory)
  expect(resumed.collaboration?.dependencies).toEqual(saved.collaboration?.dependencies)
  const rejoined = await until(member, (s) => s.collaboration?.dependencies?.revision === 1)
  expect(rejoined.collaboration?.sessionId).not.toBe(m.collaboration?.sessionId)
  await reject(host, { ...link, action: 'unlink', revision: 1 })
  await reject(host, { ...link, ...scope(resumed), action: 'unlink' })
  await send(host, { type: 'publish', action: 'task.completed', taskId: 'api' })
  await until(
    member,
    (s) =>
      s.snapshot?.tasks.find((t) => t.taskId === 'api')?.lifecycle === 'completed' &&
      s.collaboration?.dependencies?.links.length === 1
  )
  const removed = await send(host, { ...link, ...scope(resumed), action: 'unlink', revision: 1 })
  expect(removed.dependencyHistory?.entries.map((e) => e.action)).toEqual(['unlink', 'link'])
  await until(
    member,
    (s) =>
      s.collaboration?.dependencies?.revision === 2 &&
      s.collaboration.dependencies.links.length === 0
  )
}, 60000)

it('binds task ownership to authenticated devices and retires it when the grant changes', async () => {
  const { host, member, h, m } = await pair()
  const id = m.deviceId!,
    hostId = h.deviceId!
  const claim = { type: 'setOwner', ...scope(m), revision: 0, taskId: 'web', deviceId: id } as const
  expect(h.collaboration?.ownership).toEqual({ revision: 0, assignments: [] })
  await reject(member, { ...claim, deviceId: hostId })
  await reject(member, { ...claim, sessionId: h.collaboration!.sessionId })
  await reject(host, { ...claim, ...scope(h), deviceId: '0'.repeat(24) })
  await send(member, claim)
  const assigned = await until(host, (s) => s.collaboration?.ownership?.revision === 1)
  expect(assigned.ownerHistory?.entries).toMatchObject([
    { action: 'claim', operatorId: id, deviceId: id, taskId: 'web' }
  ])
  expect(assigned.snapshot).toEqual(h.snapshot)
  const theirs = await until(member, (s) => s.collaboration?.ownership?.revision === 1)
  expect(theirs).not.toHaveProperty('ownerHistory')
  await send(member, claim)
  await send(host, { ...claim, ...scope(h), revision: 1, deviceId: hostId })
  const changed = await until(member, (s) => s.collaboration?.ownership?.revision === 2)
  expect(changed.collaboration?.ownership?.assignments).toEqual([
    { taskId: 'web', deviceId: hostId, revision: 2 }
  ])
  await reject(member, { ...claim, revision: 2 })
  await reject(member, { ...claim, revision: 2, deviceId: null })
  await send(host, { ...claim, ...scope(h), revision: 2 })
  await until(member, (s) => s.collaboration?.ownership?.revision === 3)
  // Pairing and permission checks use most of the eight-command window.
  await wait(1050)
  await send(member, { ...claim, revision: 3, deviceId: null })
  await until(host, (s) => s.collaboration?.ownership?.revision === 4)
  await send(member, { ...claim, revision: 4 })
  const before = await until(host, (s) => s.collaboration?.ownership?.revision === 5)
  expect(before.ownerHistory?.entries.map((e) => e.action)).toEqual([
    'claim',
    'release',
    'transfer',
    'transfer',
    'claim'
  ])
  const paused = await send(host, { type: 'stop', teamId: h.teamId })
  expect(paused).not.toHaveProperty('ownerHistory')
  await until(member, (s) => s.mode === 'reconnecting')
  const restored = await send(host, { type: 'resume', teamId: h.teamId })
  expect(restored.ownerHistory).toEqual(before.ownerHistory)
  await until(member, (s) => s.collaboration?.ownership?.revision === 5)
  await reject(member, { ...claim, revision: 5, deviceId: null })
  await send(host, { type: 'role', id, role: 'reviewer' })
  const viewer = await until(
    member,
    (s) => s.role === 'reviewer' && s.collaboration?.ownership?.revision === 6
  )
  expect(viewer.collaboration?.ownership?.assignments).toEqual([])
  await reject(member, { ...claim, ...scope(viewer), revision: 6 })
  const history = (await send(host, { type: 'status' })).ownerHistory
  expect(history?.entries[0]).toMatchObject({
    action: 'retire',
    previousDeviceId: id,
    deviceId: null,
    operatorId: null
  })
  await send(host, { type: 'role', id, role: 'member' })
  const again = await until(member, (s) => s.role === 'member' && !!s.collaboration?.ownership)
  expect(again.collaboration?.ownership).toEqual({ revision: 6, assignments: [] })
  expect(again.recentEvents).toEqual(m.recentEvents)
}, 60000)
