import { generateKeyPairSync, sign, randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { TEAM_EVENT_TYPES, type TeamDevelopmentEvent } from '../shared/team-development-event'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import type { TeamRole } from './offline-team-project-membership'
import { prepareTeamObservations } from './team-observation-journal'
import { principal, teamScope } from './lan-team/protocol'

const scope = { organizationId: 'studio', teamId: 'platform', projectId: 'app' }
const { projectId, teamId } = scope
const alice = { actorId: 'alice', clientId: 'desktop' }
function observation(id: number): TeamDevelopmentEvent {
  return {
    schemaVersion: 1,
    projectId,
    teamId,
    eventId: `obs-${id}`,
    idempotencyKey: `key-${id}`,
    taskId: 'Task A',
    eventType: 'TEST_RESULT',
    timestamp: '2026-12-17T00:00:00Z',
    actor: { type: 'ci', id: 'alice' },
    summary: 'Team observation',
    payload: { passed: 3 },
    evidenceRefs: [{ kind: 'test', id: 'suite1' }]
  }
}

function lab() {
  const dir = mkdtempSync(join(tmpdir(), 'team-observations-'))
  const path = join(dir, 'project.sqlite')
  const open = () => {
    const journal = openOfflineTeamProjectJournal(path)
    onTestFinished(() => journal.close())
    return journal
  }
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  const host = open()
  const db = new DatabaseSync(path)
  onTestFinished(() => db.close())
  async function login(journal: typeof host, who = alice, role: TeamRole = 'member') {
    const key = generateKeyPairSync('ed25519')
    journal.setTeamMember(scope, who, true)
    journal.setProjectRole(scope, who, role)
    journal.registerDevice(who, key.publicKey)
    const session = await journal.authenticateMember(
      projectId,
      who,
      async (bytes) => sign(null, bytes, key.privateKey),
      () => true
    )
    return session!.client
  }
  return { host, open, db, login, path }
}

it('restores only the latest 48 authorized LAN reports, newest first', async () => {
  const { host, open, db, login } = lab()
  const lan = teamScope({ teamId: randomUUID(), hostKey: 'host-key' })
  const key = generateKeyPairSync('ed25519')
  const who = principal(key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'))
  host.setTeamMember(lan, who, true)
  host.setProjectRole(lan, who, 'tech-lead')
  async function connect(journal: typeof host) {
    journal.registerDevice(who, key.publicKey)
    const session = await journal.authenticateMember(
      lan.projectId,
      who,
      async (bytes) => sign(null, bytes, key.privateKey),
      () => true
    )
    return session!.client
  }
  const writer = await connect(host)
  const expected = Array.from({ length: 51 }, (_, i) => {
    const event: TeamDevelopmentEvent = {
      schemaVersion: 1,
      projectId: lan.projectId,
      teamId: lan.teamId,
      eventId: randomUUID(),
      taskId: 'Test task',
      eventType: TEAM_EVENT_TYPES[i % TEAM_EVENT_TYPES.length]!,
      timestamp: '2026-12-17T00:00:00Z',
      actor: { type: i % 2 ? 'human' : 'ci', id: who.actorId },
      summary: 'LAN task report',
      payload: {}
    }
    if (i % 3 === 0) {
      event.actor.type = 'agent'
      event.agent = { provider: i % 2 ? 'codex' : 'claude' }
    }
    expect(writer.appendObservation(lan.projectId, event).status).toBe('accepted')
    return event
  })
  const human = expected[1]!
  const impact = {
    ...human,
    eventId: randomUUID(),
    eventType: 'DEPENDENCY_IMPACT',
    summary: 'Potential task dependency impact',
    payload: {
      sourceTaskId: 'Task B',
      taskId: 'Test task',
      ownerId: who.clientId,
      kind: 'api',
      basis: 'dependency'
    }
  }
  expect(writer.appendObservation(lan.projectId, impact).status).toBe('accepted')
  for (const extra of [
    { eventId: 'not-a-uuid' },
    { timestamp: '2026-12-17T00:00:00+01:00' },
    { payload: { passed: 3 } },
    { evidenceRefs: [] },
    { taskId: undefined },
    { agent: { provider: 'codex' } },
    { actor: { type: 'agent', id: who.actorId }, agent: { provider: 'unknown' } }
  ]) {
    expect(
      writer.appendObservation(lan.projectId, { ...human, eventId: randomUUID(), ...extra }).status
    ).toBe('invalid')
  }
  const reader = await connect(open())
  expect(reader.recentLanReports(lan.projectId)).toEqual(expected.slice(3).toReversed())
  expect(reader.recentLanReports('other')).toBeNull()
  expect((await login(host)).recentLanReports(projectId)).toBeNull()
  db.prepare('UPDATE team_observations SET client_id=? WHERE event_id=?').run(
    'f'.repeat(24),
    human.eventId
  )
  expect(reader.recentLanReports(lan.projectId)).toHaveLength(48)
  db.prepare('UPDATE team_observations SET client_id=? WHERE event_id=?').run(
    'f'.repeat(24),
    expected[50]!.eventId
  )
  expect(() => reader.recentLanReports(lan.projectId)).toThrow(/LAN task report/)
  host.setTeamMember(lan, who, false)
  expect(reader.recentLanReports(lan.projectId)).toBeNull()
})

it('keeps all 17 self-reported event types and evidence separate from trusted commands', async () => {
  const { host, login, db } = lab()
  const writer = await login(host, alice, 'tech-lead')
  const expected = TEAM_EVENT_TYPES.map((eventType, index) => {
    const event: TeamDevelopmentEvent = { ...observation(index), eventType, payload: {} }
    if (eventType === 'DEPENDENCY_IMPACT') {
      event.actor = { type: 'human', id: alice.actorId }
      event.payload = {
        sourceTaskId: 'Task B',
        taskId: 'Task A',
        ownerId: 'a'.repeat(24),
        kind: 'schema',
        basis: 'dependency'
      }
      event.summary = 'Potential task dependency impact'
    }
    if (eventType === 'FILES_CHANGED' || eventType === 'PLAN_CHANGED') {
      event.actor = { type: 'agent', id: alice.actorId }
      event.agent = { provider: eventType === 'PLAN_CHANGED' ? 'claude' : 'codex' }
      event.scope = { files: ['src/api.ts'] }
    }
    const entry = { sequence: index + 1, event }
    expect(writer.appendObservation(projectId, event)).toEqual({ status: 'accepted', ...entry })
    return entry
  })
  expect(writer.readObservations(projectId, 0)).toEqual({
    entries: expected,
    cursor: 17,
    hasMore: false
  })
  expect(writer.readMap(projectId)).toMatchObject({ cursor: 0, snapshot: { tasks: [] } })
  expect(writer.pull(projectId, 0)?.entries).toEqual([])
  expect(
    db.prepare('SELECT actor_id, client_id, role FROM team_observations WHERE sequence=1').get()
  ).toMatchObject({ actor_id: 'alice', client_id: 'desktop', role: 'tech-lead' })
})

it('replays interleaved clients in commit order across pages and handles stale cursors', async () => {
  const { host, open, login } = lab()
  const writer = await login(host)
  const other = await login(open(), { actorId: 'bob', clientId: 'second' })
  const expected = Array.from({ length: 211 }, (_, i) => {
    const event = observation(i)
    const client = i % 2 ? writer : other
    if (client === other) {
      event.actor.id = 'bob'
    }
    expect(client.appendObservation(projectId, event)).toMatchObject({
      status: 'accepted',
      sequence: i + 1
    })
    return { sequence: i + 1, event }
  })
  expect(other.readObservations(projectId, 0)).toEqual({
    entries: expected.slice(0, 100),
    cursor: 100,
    hasMore: true
  })
  expect(writer.readObservations(projectId, 100)).toEqual({
    entries: expected.slice(100, 200),
    cursor: 200,
    hasMore: true
  })
  expect(writer.readObservations(projectId, 200)).toEqual({
    entries: expected.slice(200),
    cursor: 211,
    hasMore: false
  })
  expect(other.readObservations(projectId, 211)).toEqual({
    entries: [],
    cursor: 211,
    hasMore: false
  })
  for (const cursor of [-1, 1.5, 212, Number.NaN]) {
    expect(writer.readObservations(projectId, cursor)).toBeNull()
  }
})

it('shares the outer decision transaction and rechecks the session before a write', () => {
  const { db } = lab()
  const connect = prepareTeamObservations(db)
  const member = { ...scope, ...alice, role: 'tech-lead' as const, canPublish: true }
  const client = connect(() => member)
  db.exec('BEGIN IMMEDIATE')
  try {
    expect(client.appendObservation(projectId, observation(1))).toMatchObject({
      status: 'accepted'
    })
    expect(db.isTransaction).toBe(true)
    expect(client.readObservations(projectId)?.cursor).toBe(1)
  } finally {
    db.exec('ROLLBACK')
  }
  expect(client.readObservations(projectId)?.entries).toEqual([])
  let active = true
  const retired = connect(() => {
    const grant = active ? member : undefined
    active = false
    return grant
  })
  expect(retired.appendObservation(projectId, observation(1))).toEqual({ status: 'denied' })
  expect(client.readObservations(projectId)?.entries).toEqual([])
})

it('serializes concurrent writers and deduplicates retries after the writer lock clears', () => {
  const { db, path } = lab()
  const grant = { ...scope, ...alice, role: 'member' as const, canPublish: true }
  const other = new DatabaseSync(path)
  onTestFinished(() => other.close())
  other.exec('PRAGMA busy_timeout = 0')
  const first = prepareTeamObservations(db)(() => grant)
  const second = prepareTeamObservations(other)(() => grant)
  const event = observation(1)
  db.exec('BEGIN IMMEDIATE')
  try {
    expect(first.appendObservation(projectId, event)).toMatchObject({ status: 'accepted' })
    expect(() => second.appendObservation(projectId, event)).toThrow(/locked/)
    expect(second.readObservations(projectId)?.entries).toEqual([])
    db.exec('COMMIT')
  } finally {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
  }
  expect(second.appendObservation(projectId, event)).toEqual({
    status: 'duplicate',
    sequence: 1,
    event
  })
  expect(second.appendObservation(projectId, observation(2))).toMatchObject({
    status: 'accepted',
    sequence: 2
  })
  expect(first.readObservations(projectId)?.cursor).toBe(2)
})

it('reopens after a failed write and rejects request collisions across sessions and clients', async () => {
  const { path, login, db } = lab()
  const first = openOfflineTeamProjectJournal(path)
  const event = observation(1)
  try {
    const client = await login(first)
    db.exec(
      "CREATE TRIGGER interrupt BEFORE INSERT ON team_observations BEGIN SELECT RAISE(ABORT,'interrupted'); END"
    )
    expect(() => client.appendObservation(projectId, event)).toThrow('interrupted')
    db.exec('DROP TRIGGER interrupt')
    expect(client.appendObservation(projectId, event)).toMatchObject({
      status: 'accepted',
      sequence: 1
    })
  } finally {
    first.close()
  }
  const next = openOfflineTeamProjectJournal(path)
  try {
    const client = await login(next)
    expect(client.appendObservation(projectId, event)).toEqual({
      status: 'duplicate',
      sequence: 1,
      event
    })
    expect(client.appendObservation(projectId, { ...event, payload: { passed: 8 } })).toEqual({
      status: 'request_conflict'
    })
    expect(client.appendObservation(projectId, { ...event, eventId: 'different' })).toEqual({
      status: 'request_conflict'
    })
    const other = await login(next, { ...alice, clientId: 'tablet' })
    expect(other.appendObservation(projectId, event)).toEqual({ status: 'request_conflict' })
    expect(other.readObservations(projectId)).toEqual({
      entries: [{ sequence: 1, event }],
      cursor: 1,
      hasMore: false
    })
    db.exec("UPDATE team_observations SET actor_id='mallory'")
    expect(() => client.readObservations(projectId)).toThrow(/observation/i)
  } finally {
    next.close()
  }
})

it('rejects unsafe input, spoofed publishers and stale or unscoped access', async () => {
  const { host, login } = lab()
  const writer = await login(host)
  const event = observation(1)
  const invalid = [
    { schemaVersion: 2 },
    { eventType: 'UNKNOWN' },
    { actor: { type: 'system', id: 'alice' } },
    { actor: { type: 'human', id: 'bob' } },
    { projectId: 'other' },
    { teamId: 'other' },
    { summary: 'token=abcdef' },
    { scope: { files: ['.env'] } },
    { payload: { secret: 'token' } },
    { payload: { source: 'raw' } },
    { payload: { command: 'test' } },
    { payload: { body: 'raw' } },
    { scope: { files: Array(100).fill('x'.repeat(110)) } }
  ]
  for (const change of invalid) {
    expect(writer.appendObservation(projectId, { ...event, ...change })).toEqual({
      status: 'invalid'
    })
  }
  expect(writer.readObservations(projectId)?.entries).toEqual([])
  expect(writer.readObservations('other')).toBeNull()
  host.setProjectRole(scope, alice, 'reviewer')
  expect(writer.readObservations(projectId)).toBeNull()
  expect(writer.appendObservation(projectId, event)).toEqual({ status: 'denied' })
  const reviewer = await login(host, alice, 'reviewer')
  expect(reviewer.appendObservation(projectId, event)).toEqual({ status: 'denied' })
  expect(
    reviewer.appendObservation(projectId, { ...event, eventType: 'REVIEW_FINDING_CREATED' })
  ).toMatchObject({ status: 'accepted' })
  host.setTeamMember(scope, alice, false)
  expect(reviewer.readObservations(projectId)).toBeNull()
  expect(reviewer.appendObservation(projectId, event)).toEqual({ status: 'denied' })
  const legacy = host.connect(() => ({ ...alice, projectId: 'legacy', canPublish: true }))
  expect(legacy.readObservations('legacy')).toBeNull()
  expect(legacy.appendObservation('legacy', event)).toEqual({ status: 'denied' })
})
