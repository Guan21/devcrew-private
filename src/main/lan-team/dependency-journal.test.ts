import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { principal, publishTask, teamScope } from './protocol'
import type { LanDependencyCommand } from '../../shared/lan-collaboration'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lan-dependencies-'))
  const path = join(root, 'team.sqlite')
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
  const scope = teamScope({ teamId: randomUUID(), hostKey: 'host' })
  journal.setTeamMember(scope, host, true)
  journal.setProjectRole(scope, host, 'tech-lead')
  journal.registerDevice(host, key.publicKey)
  const session = await journal.authenticateMember(
    scope.projectId,
    host,
    async (bytes) => sign(null, bytes, key.privateKey),
    () => true
  )
  const client = session!.client
  const task = (taskId: string) =>
    expect(
      publishTask(client, scope.projectId, host.actorId, {
        type: 'publish',
        taskId,
        action: 'task.started'
      })
    ).toBe('ok')
  for (const id of ['A', 'B', 'C']) {
    task(id)
  }
  const first: LanDependencyCommand = {
    type: 'setDependency',
    sessionId: randomUUID(),
    teamId: scope.teamId,
    taskId: 'A',
    dependsOn: 'B',
    action: 'link',
    revision: 0
  }
  const apply = (patch: Partial<LanDependencyCommand> = {}) =>
    journal.recordLanDependency(scope, host, { ...first, ...patch })
  return { root, path, journal, other, db, host, scope, client, first, apply, task }
}

it('orders links across writers, deduplicates retries and recovers without changing task progress', async () => {
  const { journal, other, path, host, scope, client, first, apply } = await setup()
  expect(client).not.toHaveProperty('recordLanDependency')
  expect(client).not.toHaveProperty('readLanDependencyHistory')
  expect(journal.readLanDependencies(scope, host)).toEqual({ revision: 0, links: [] })
  const state = apply()
  expect(state).toEqual({ revision: 1, links: [{ taskId: 'A', dependsOn: 'B' }] })
  expect(other.recordLanDependency(scope, host, first)).toEqual(state)
  expect(other.recordLanDependency(scope, host, { ...first, dependsOn: 'C' })).toBeNull()
  expect(apply({ revision: 1 })).toBeNull()
  expect(apply({ revision: 1, dependsOn: 'C', action: 'unlink' })).toBeNull()
  const link = apply({ revision: 1, taskId: 'B', dependsOn: 'C' })
  expect(link?.revision).toBe(2)
  expect(apply()).toBeNull()
  expect(apply({ revision: 2, taskId: 'C', dependsOn: 'A' })).toBeNull()
  expect(apply({ revision: 2, taskId: 'B', dependsOn: 'A' })).toBeNull()
  expect(other.readLanDependencies(scope, host)).toEqual(link)
  const unlink = { ...first, revision: 2, action: 'unlink' as const }
  const cleared = apply(unlink)
  expect(cleared).toEqual({ revision: 3, links: [{ taskId: 'B', dependsOn: 'C' }] })
  const reopened = openOfflineTeamProjectJournal(path)
  try {
    expect(reopened.recordLanDependency(scope, host, unlink)).toEqual(cleared)
    expect(reopened.readLanDependencies(scope, host)).toEqual(cleared)
    const history = reopened.readLanDependencyHistory(scope, host)!
    expect(history.entries.map((e) => [e.revision, e.action])).toEqual([
      [3, 'unlink'],
      [2, 'link'],
      [1, 'link']
    ])
    expect(history.entries[0]).toEqual({
      revision: 3,
      taskId: 'A',
      dependsOn: 'B',
      action: 'unlink',
      operatorId: host.clientId,
      recordedAt: expect.any(Number)
    })
    expect(history.hasMore).toBe(false)
    expect(JSON.stringify(history)).not.toContain(first.sessionId)
  } finally {
    reopened.close()
  }
  expect(client.readMap(scope.projectId)?.cursor).toBe(3)
  expect(apply({ revision: 3, taskId: 'C', dependsOn: 'A' })?.revision).toBe(4)
})

it('checks actual task evidence, scope, membership and revision even on a retry', async () => {
  const { journal, other, db, scope, host, first, apply } = await setup()
  for (const patch of [
    { dependsOn: 'unknown' },
    { taskId: 'unknown' },
    { dependsOn: 'A' },
    { teamId: randomUUID() },
    { revision: -1 },
    { revision: 1 }
  ]) {
    expect(apply(patch)).toBeNull()
  }
  expect(apply({ ...first, operatorId: host.clientId } as LanDependencyCommand)).toBeNull()
  expect(apply()?.revision).toBe(1)
  for (const bad of [
    { ...scope, teamId: randomUUID() },
    { ...scope, projectId: 'foreign' },
    { ...scope, organizationId: 'other' }
  ]) {
    expect(journal.readLanDependencies(bad, host)).toBeUndefined()
    expect(journal.recordLanDependency(bad, host, first)).toBeNull()
  }
  for (const role of ['member', 'reviewer', 'admin', null] as const) {
    other.setProjectRole(scope, host, role)
    expect(apply()).toBeNull()
    expect(journal.readLanDependencyHistory(scope, host)).toBeUndefined()
    expect(journal.readLanDependencies(scope, host)).toBeUndefined()
  }
  other.setProjectRole(scope, host, 'tech-lead')
  db.exec("UPDATE team_project_events SET request_id='corrupt' WHERE sequence=2")
  expect(apply()).toBeNull()
  expect(apply({ revision: 1, action: 'unlink' })).toBeNull()
  expect(journal.readLanDependencyHistory(scope, host)?.entries).toHaveLength(1)
})

it('rolls back audit and edge changes together and bounds the host history', async () => {
  const { db, scope, host, apply, journal } = await setup()
  db.exec(
    "CREATE TRIGGER abort_link BEFORE INSERT ON lan_dependency_links BEGIN SELECT RAISE(ABORT, 'fault'); END;"
  )
  expect(apply()).toBeNull()
  expect(journal.readLanDependencyHistory(scope, host)?.entries).toEqual([])
  expect(journal.readLanDependencies(scope, host)).toEqual({ revision: 0, links: [] })
  db.exec('DROP TRIGGER abort_link')
  for (let i = 0; i < 22; i++) {
    expect(apply({ revision: i, action: i % 2 ? 'unlink' : 'link' })?.revision).toBe(i + 1)
  }
  const history = journal.readLanDependencyHistory(scope, host)!
  expect(history.entries).toHaveLength(20)
  expect(history.entries.at(-1)?.revision).toBe(3)
  expect(history.hasMore).toBe(true)
  expect(journal.readLanDependencies(scope, host)).toEqual({ revision: 22, links: [] })
})

it('limits active links and allows another after a removal', async () => {
  const { task, apply } = await setup()
  for (let i = 0; i <= 64; i++) {
    task(`user-${i}`)
  }
  for (let i = 0; i < 64; i++) {
    expect(apply({ revision: i, dependsOn: `user-${i}` })?.links).toHaveLength(i + 1)
  }
  expect(apply({ revision: 64, dependsOn: 'user-64' })).toBeNull()
  expect(apply({ revision: 64, dependsOn: 'user-0', action: 'unlink' })?.links).toHaveLength(63)
  expect(apply({ revision: 65, dependsOn: 'user-64' })?.links).toHaveLength(64)
})

it('fails closed on an inconsistent stored projection while preserving the history', async () => {
  const { db, scope, host, journal, apply } = await setup()
  expect(apply()?.revision).toBe(1)
  db.exec('DELETE FROM lan_dependency_links')
  expect(journal.readLanDependencies(scope, host)).toBeUndefined()
  expect(apply({ revision: 1, dependsOn: 'C' })).toBeNull()
  expect(journal.readLanDependencyHistory(scope, host)?.entries).toHaveLength(1)
})
