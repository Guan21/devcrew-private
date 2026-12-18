import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, type TestContext } from 'vitest'
import { createActivityGraph } from '../shared/activity-graph/activity-graph-reducer'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import { replayTeamBatch } from './offline-team-project-map-client'

const projectId = 'project-a'
function request(i: number, project = projectId) {
  return {
    version: DEVELOPMENT_EVENT_VERSION,
    projectId: project,
    taskId: `task-${i}`,
    eventId: `request-${i}`,
    eventType: 'task.started',
    occurredAt: '2026-12-13T01:00:00Z',
    actor: { type: 'human', id: 'alice' },
    source: 'test',
    payload: {}
  }
}

function fixture(ctx: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'team-integrity-'))
  const path = join(directory, 'journal.db')
  const journal = openOfflineTeamProjectJournal(path)
  const db = new DatabaseSync(path)
  ctx.onTestFinished(() => {
    db.close()
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const client = journal.connect((id) => ({
    projectId: id,
    actorId: 'alice',
    clientId: 'client-a',
    canPublish: true
  }))
  const written = client.publish(projectId, request(1))
  if (written.status !== 'accepted') {
    throw new Error('Missing initial event')
  }
  return { client, db, written, path }
}

for (const [reason, patch] of [
  ['different task', { taskId: 'task-2' }],
  ['different action', { eventType: 'task.completed' }],
  ['foreign project', { projectId: 'project-b' }],
  ['wrong actor', { actor: { type: 'human', id: 'bob' } }],
  ['wrong source', { source: 'unknown' }],
  ['disallowed event', { payload: { title: 'not a manual task' } }],
  ['invalid server id', { eventId: '-'.repeat(36) }]
] as const) {
  it(`rejects stored ${reason} during reads, subscriptions and idempotent retries`, async (ctx) => {
    const { client, db, written } = fixture(ctx)
    db.prepare('UPDATE team_project_events SET event_json = ? WHERE sequence = 1').run(
      JSON.stringify({ ...written.event, ...patch })
    )
    expect(() => client.pull(projectId, 0)).toThrow()
    expect(() => client.readMap(projectId)).toThrow()
    const stream = client.subscribeMap(projectId, new AbortController().signal)!
    await expect(stream.next()).rejects.toThrow()
    expect(() => client.publish(projectId, request(1))).toThrow()
    expect(db.prepare('SELECT COUNT(*) AS n FROM team_project_events').get()?.n).toBe(1)
  })
}

it('rejects a mismatched request key before returning an event to a subscriber', (ctx) => {
  const { client, db, written } = fixture(ctx)
  db.exec("UPDATE team_project_events SET request_id = 'other' WHERE sequence = 1")
  expect(() => client.pull(projectId, 0)).toThrow()
  expect(() =>
    client.subscribe(projectId, 1, new AbortController().signal, written.event.eventId)
  ).toThrow()
})

it('recognizes an equivalent retry when the persisted JSON keys were reordered', (ctx) => {
  const { client, db, written } = fixture(ctx)
  const input = { ...request(1), source: 'offline-team-journal' }
  db.prepare('UPDATE team_project_events SET request_json = ? WHERE sequence = 1').run(
    JSON.stringify(Object.fromEntries(Object.entries(input).toReversed()))
  )
  expect(client.publish(projectId, request(1))).toEqual({ ...written, status: 'duplicate' })
  expect(client.publish(projectId, { ...request(1), taskId: 'other' }).status).toBe(
    'request_conflict'
  )
  expect(client.pull(projectId, 0)?.entries).toEqual([{ sequence: 1, event: written.event }])
})

it('never skips missing rows at the start of the next page', (ctx) => {
  const { client, db } = fixture(ctx)
  const insert = db.prepare(`
    INSERT INTO team_project_events
      (project_id, sequence, actor_id, client_id, request_id, request_json, event_json)
    VALUES (?, ?, 'alice', 'client-a', ?, ?, ?)
  `)
  db.exec('BEGIN')
  for (let i = 2; i <= 102; i++) {
    const input = { ...request(i), source: 'offline-team-journal' }
    insert.run(
      projectId,
      i,
      input.eventId,
      JSON.stringify(input),
      JSON.stringify({ ...input, eventId: randomUUID() })
    )
  }
  db.exec('COMMIT')
  const first = client.pull(projectId, 0)!
  expect(first).toMatchObject({ cursor: 100, hasMore: true })
  expect(client.pull(projectId, 100)).toMatchObject({ cursor: 102, hasMore: false })
  db.exec('DELETE FROM team_project_events WHERE sequence=101')
  expect(() => client.pull(projectId, first.cursor)).toThrow()
  expect(() => client.readMap(projectId)).toThrow()
})

it('retains scoped retry identity but disallows two committed rows with the same event ID', (ctx) => {
  const { client, db, written } = fixture(ctx)
  expect(client.publish(projectId, request(1))).toEqual({ ...written, status: 'duplicate' })
  expect(client.publish(projectId, request(2)).status).toBe('accepted')
  const update = db.prepare(
    "UPDATE team_project_events SET event_json=json_set(event_json,'$.eventId',?) WHERE project_id=? AND sequence=?"
  )
  expect(() => update.run(written.event.eventId, projectId, 2)).toThrow()
  expect(client.publish('project-b', request(1, 'project-b')).status).toBe('accepted')
  update.run(written.event.eventId, 'project-b', 1)
  expect(client.readMap('project-b')?.cursor).toBe(1)
})

it('refuses to index conflicting historical IDs without altering the existing records', (ctx) => {
  const { client, db, written, path } = fixture(ctx)
  expect(client.publish(projectId, request(2)).status).toBe('accepted')
  db.exec('DROP INDEX team_project_committed_id')
  db.prepare(
    "UPDATE team_project_events SET event_json=json_set(event_json,'$.eventId',?) WHERE sequence=2"
  ).run(written.event.eventId)
  const before = db.prepare('SELECT * FROM team_project_events ORDER BY sequence').all()
  expect(() => openOfflineTeamProjectJournal(path)).toThrow(/UNIQUE/)
  expect(db.prepare('SELECT * FROM team_project_events ORDER BY sequence').all()).toEqual(before)
})

function entry(sequence: number, eventId: string) {
  return { sequence, event: { ...request(sequence), source: 'offline-team-journal', eventId } }
}
function batch(...entries: ReturnType<typeof entry>[]) {
  return { type: 'events', entries, hasMore: false, cursor: entries.at(-1)!.sequence }
}
it('rejects malformed or reused server IDs within and across pages without poisoning a retry', () => {
  const first = randomUUID(),
    second = randomUUID()
  const initial = { graph: createActivityGraph(), cursor: 0 }
  expect(() => replayTeamBatch(batch(entry(1, '-'.repeat(36))), projectId, initial)).toThrow()
  expect(() =>
    replayTeamBatch(batch(entry(1, first), entry(2, first)), projectId, initial)
  ).toThrow()
  const state = replayTeamBatch(batch(entry(1, first)), projectId, initial)
  expect(() =>
    replayTeamBatch(batch(entry(2, second), entry(3, first)), projectId, state)
  ).toThrow()
  expect(replayTeamBatch(batch(entry(2, second)), projectId, state).cursor).toBe(2)
})
