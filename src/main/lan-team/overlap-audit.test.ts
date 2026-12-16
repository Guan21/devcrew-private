import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { principal, publishTask, teamScope } from './protocol'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lan-overlap-'))
  const path = join(root, 'project.sqlite')
  const journal = openOfflineTeamProjectJournal(path)
  const other = openOfflineTeamProjectJournal(path)
  const db = new DatabaseSync(path)
  onTestFinished(() => {
    db.close()
    other.close()
    journal.close()
    rmSync(root, { recursive: true, force: true })
  })
  const key = generateKeyPairSync('ed25519')
  const host = principal(key.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'))
  const scope = teamScope({ teamId: randomUUID(), hostKey: 'test-host' })
  journal.setTeamMember(scope, host, true)
  journal.setProjectRole(scope, host, 'tech-lead')
  journal.registerDevice(host, key.publicKey)
  const session = await journal.authenticateMember(
    scope.projectId,
    host,
    async (b) => sign(null, b, key.privateKey),
    () => true
  )
  const client = session!.client
  for (const taskId of ['one', 'two', 'three']) {
    expect(
      publishTask(client, scope.projectId, host.actorId, {
        type: 'publish',
        taskId,
        action: 'task.started'
      })
    ).toBe('ok')
  }
  const first = {
    warningId: randomUUID(),
    revision: 0,
    decision: 'acknowledged' as const,
    taskIds: ['one', 'two']
  }
  return { journal, other, scope, host, first, client, path, db }
}

it('applies revision checks across two writers and keeps an exact retry idempotent across reopen', async () => {
  const { journal, other, scope, host, first, path, client } = await setup()
  expect(journal.readLanOverlapHistory(scope, host)).toEqual({
    projectId: scope.projectId,
    entries: [],
    hasMore: false
  })
  const entry = journal.recordLanOverlap(scope, host, first)
  expect(entry).toEqual({
    ...first,
    revision: 1,
    sequence: 1,
    operatorId: host.clientId,
    recordedAt: expect.any(Number)
  })
  expect(other.recordLanOverlap(scope, host, first)).toEqual(entry)
  expect(other.recordLanOverlap(scope, host, { ...first, decision: 'dismissed' })).toBeNull()
  expect(
    other.recordLanOverlap(scope, host, {
      ...first,
      revision: 1,
      decision: 'dismissed',
      taskIds: ['one', 'three']
    })
  ).toBeNull()
  expect(
    other.recordLanOverlap(scope, host, { ...first, revision: 1, decision: 'dismissed' })?.revision
  ).toBe(2)
  expect(other.recordLanOverlap(scope, host, { ...first, revision: 2 })).toBeNull()
  expect(journal.recordLanOverlap(scope, host, first)).toBeNull()
  const reopen = { ...first, revision: 2, decision: 'reopened' as const }
  const reopened = journal.recordLanOverlap(scope, host, reopen)
  const restored = openOfflineTeamProjectJournal(path)
  try {
    expect(restored.recordLanOverlap(scope, host, reopen)).toEqual(reopened)
    expect(restored.readLanOverlapHistory(scope, host)?.entries.map((e) => e.decision)).toEqual([
      'reopened',
      'dismissed',
      'acknowledged'
    ])
    expect(restored.recordLanOverlap(scope, host, { ...first, revision: 3 })?.revision).toBe(4)
  } finally {
    restored.close()
  }
  expect(client.readMap(scope.projectId)?.cursor).toBe(3)
  expect(client).not.toHaveProperty('recordLanOverlap')
  expect(client).not.toHaveProperty('readLanOverlapHistory')
})

it('rechecks scoped host authority on every read, write and retry', async () => {
  const { journal, other, scope, host, first } = await setup()
  expect(journal.recordLanOverlap(scope, host, first)).not.toBeNull()
  for (const bad of [
    { ...scope, teamId: 'other' },
    { ...scope, organizationId: 'bad' },
    { ...scope, projectId: 'wrong' }
  ]) {
    expect(journal.readLanOverlapHistory(bad, host)).toBeUndefined()
    expect(journal.recordLanOverlap(bad, host, first)).toBeNull()
  }
  for (const role of ['reviewer', 'member', 'admin', null] as const) {
    other.setProjectRole(scope, host, role)
    expect(journal.readLanOverlapHistory(scope, host)).toBeUndefined()
    expect(journal.recordLanOverlap(scope, host, first)).toBeNull()
  }
  other.setProjectRole(scope, host, 'tech-lead')
  other.setTeamMember(scope, host, false)
  expect(journal.recordLanOverlap(scope, host, first)).toBeNull()
  expect(journal.readLanOverlapHistory(scope, host)).toBeUndefined()
})

it('rejects malformed decisions, foreign tasks, raw paths and unsupported transitions', async () => {
  const { journal, scope, host, first } = await setup()
  for (const patch of [
    { taskIds: [] },
    { taskIds: ['one', 'one'] },
    { taskIds: ['missing'] },
    { taskIds: ['two', 'one'] },
    { taskIds: Array.from({ length: 34 }, (_, i) => String(i)) },
    { revision: 1 },
    { revision: -1 },
    { decision: 'reopened' },
    { decision: 'blocked' },
    { warningId: 'private-file.txt' },
    { path: 'src/private.ts' },
    { operatorId: 'spoofed' }
  ]) {
    expect(journal.recordLanOverlap(scope, host, { ...first, ...patch } as typeof first)).toBeNull()
  }
  expect(journal.readLanOverlapHistory(scope, host)?.entries).toEqual([])
  expect(journal.recordLanOverlap(scope, host, first)).not.toBeNull()
  expect(journal.recordLanOverlap(scope, host, { ...first, revision: 1 })).toBeNull()
  expect(
    journal.recordLanOverlap(scope, host, { ...first, revision: 1, decision: 'reopened' })?.revision
  ).toBe(2)
})

it('returns only the most recent 20 decisions and rolls back failed appends', async () => {
  const { journal, scope, host, first, db } = await setup()
  db.exec(
    "CREATE TRIGGER reject_decision BEFORE INSERT ON lan_overlap_audit BEGIN SELECT RAISE(ABORT, 'refuse'); END"
  )
  expect(journal.recordLanOverlap(scope, host, first)).toBeNull()
  db.exec('DROP TRIGGER reject_decision')
  for (let i = 0; i < 21; i++) {
    expect(
      journal.recordLanOverlap(scope, host, { ...first, warningId: randomUUID(), taskIds: ['one'] })
        ?.revision
    ).toBe(1)
  }
  const history = journal.readLanOverlapHistory(scope, host)!
  expect(history.entries.map((e) => e.sequence)).toEqual(
    Array.from({ length: 20 }, (_, i) => 21 - i)
  )
  expect(history.hasMore).toBe(true)
  db.exec("UPDATE lan_overlap_audit SET task_ids='not-json' WHERE sequence=21")
  expect(journal.readLanOverlapHistory(scope, host)).toBeUndefined()
})

it('checks every task against validated events in this project and caps the evidence set at 33 tasks', async () => {
  const { journal, scope, host, first, db, client } = await setup()
  const taskIds = [...first.taskIds, 'three']
  for (let index = 0; index < 31; index++) {
    const taskId = `task-${index}`
    expect(
      publishTask(client, scope.projectId, host.actorId, {
        type: 'publish',
        taskId,
        action: 'task.started'
      })
    ).toBe('ok')
    taskIds.push(taskId)
  }
  const sorted = taskIds.toSorted()
  expect(journal.recordLanOverlap(scope, host, { ...first, taskIds: sorted })).toBeNull()
  const exact = { ...first, taskIds: sorted.slice(0, 33) }
  expect(journal.recordLanOverlap(scope, host, exact)?.taskIds).toEqual(exact.taskIds)
  db.exec(
    `UPDATE team_project_events SET request_json = json_set(request_json,'$.taskId','wrong') WHERE sequence=1`
  )
  expect(journal.recordLanOverlap(scope, host, first)).toBeNull()
  expect(journal.recordLanOverlap(scope, host, { ...first, warningId: randomUUID() })).toBeNull()
  expect(journal.readLanOverlapHistory(scope, host)?.entries).toHaveLength(1)
}, 30000)

it('never attributes a prior decision to another eligible operator or another project', async () => {
  const { journal, scope, host, first } = await setup()
  const replacement = principal('replacement')
  journal.setTeamMember(scope, replacement, true)
  journal.setProjectRole(scope, replacement, 'tech-lead')
  const alternate = teamScope({ teamId: randomUUID(), hostKey: 'test-host' })
  journal.setTeamMember(alternate, host, true)
  journal.setProjectRole(alternate, host, 'tech-lead')
  expect(journal.recordLanOverlap(scope, host, first)).not.toBeNull()
  expect(journal.recordLanOverlap(scope, replacement, first)).toBeNull()
  expect(
    journal.recordLanOverlap(scope, replacement, { ...first, revision: 1, decision: 'reopened' })
  ).toBeNull()
  expect(journal.readLanOverlapHistory(scope, replacement)?.entries).toEqual([])
  expect(journal.recordLanOverlap(alternate, host, first)).toBeNull()
  expect(journal.readLanOverlapHistory(alternate, host)?.entries).toEqual([])
})
