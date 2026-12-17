import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { openOfflineTeamProjectJournal } from '../offline-team-project-journal'
import { principal, publishTask, teamScope } from './protocol'
import type { LanOwnerCommand } from '../../shared/lan-ownership'

async function setup() {
  const root = mkdtempSync(join(tmpdir(), 'lan-owners-'))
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
  const member = { actorId: 'node-111111111111111111111111', clientId: '1'.repeat(24) }
  const second = { actorId: 'node-222222222222222222222222', clientId: '2'.repeat(24) }
  for (const p of [member, second]) {
    journal.setTeamMember(scope, p, true)
    journal.setProjectRole(scope, p, p === member ? 'member' : 'tech-lead')
  }
  const first: LanOwnerCommand = {
    type: 'setOwner',
    teamId: scope.teamId,
    sessionId: randomUUID(),
    taskId: 'A',
    deviceId: member.clientId,
    revision: 0
  }
  const apply = (actor = host, patch: Partial<LanOwnerCommand> = {}) =>
    journal.recordLanOwner(scope, host, actor, { ...first, ...patch })
  const history = () => journal.readLanOwnerHistory(scope, host)
  const state = () => journal.readLanOwnership(scope, host)
  return {
    scope,
    host,
    client,
    member,
    second,
    journal,
    other,
    first,
    history,
    apply,
    state,
    db,
    path,
    task
  }
}

it('persists host transfer, member release and claim with exact retries across connections', async () => {
  const { scope, host, client, member, second, other, first, history, apply, state, path } =
    await setup()
  expect(client).not.toHaveProperty('recordLanOwner')
  expect(client).not.toHaveProperty('readLanOwnerHistory')
  expect(state()).toEqual({ revision: 0, assignments: [] })
  const initial = apply()
  expect(initial).toEqual({
    revision: 1,
    assignments: [{ taskId: 'A', deviceId: member.clientId, revision: 1 }]
  })
  expect(other.recordLanOwner(scope, host, host, first)).toEqual(initial)
  expect(apply(host, { sessionId: randomUUID() })).toBeNull()
  expect(apply(member)).toBeNull()
  expect(apply(second, { deviceId: second.clientId, revision: 1 })).toBeNull()
  expect(apply(second, { deviceId: null, revision: 1 })).toBeNull()
  expect(apply(member, { deviceId: second.clientId, revision: 1 })).toBeNull()
  expect(apply(host, { revision: 1, deviceId: second.clientId })?.revision).toBe(2)
  expect(apply(second, { revision: 2, deviceId: null })).toEqual({ revision: 3, assignments: [] })
  expect(apply(second, { revision: 2, deviceId: null })).toEqual({ revision: 3, assignments: [] })
  expect(apply(second, { revision: 3 })).toBeNull()
  expect(apply(member, { revision: 3 })?.revision).toBe(4)
  const reopened = openOfflineTeamProjectJournal(path)
  try {
    expect(reopened.readLanOwnership(scope, host)).toEqual({
      revision: 4,
      assignments: [{ taskId: 'A', deviceId: member.clientId, revision: 4 }]
    })
    expect(reopened.readLanOwnerHistory(scope, host)).toEqual(history())
  } finally {
    reopened.close()
  }
  expect(
    history()?.entries.map((e) => [
      e.revision,
      e.action,
      e.operatorId,
      e.previousDeviceId,
      e.deviceId
    ])
  ).toEqual([
    [4, 'claim', member.clientId, null, member.clientId],
    [3, 'release', second.clientId, second.clientId, null],
    [2, 'transfer', host.clientId, member.clientId, second.clientId],
    [1, 'assign', host.clientId, null, member.clientId]
  ])
  expect(JSON.stringify(history())).not.toContain(first.sessionId)
  expect(client.readMap(scope.projectId)?.cursor).toBe(3)
})

it('retires changed grants even after restoration and never retires an offline, unchanged holder', async () => {
  const { scope, host, member, second, other, history, apply, state } = await setup()
  expect(apply()?.revision).toBe(1)
  expect(apply(host, { taskId: 'B', deviceId: member.clientId, revision: 1 })?.revision).toBe(2)
  expect(apply(host, { taskId: 'C', deviceId: second.clientId, revision: 2 })?.revision).toBe(3)
  other.setProjectRole(scope, member, 'reviewer')
  other.setProjectRole(scope, member, 'member')
  expect(apply(host, { revision: 3, deviceId: null })).toBeNull()
  expect(state()).toEqual({
    revision: 5,
    assignments: [{ taskId: 'C', deviceId: second.clientId, revision: 3 }]
  })
  expect(history()?.entries.slice(0, 2)).toMatchObject(
    ['B', 'A'].map((taskId) => ({
      taskId,
      action: 'retire',
      deviceId: null,
      operatorId: null,
      previousDeviceId: member.clientId
    }))
  )
  other.setTeamMember(scope, second, false)
  other.setTeamMember(scope, second, true)
  expect(state()).toEqual({ revision: 6, assignments: [] })
  expect(state()?.revision).toBe(6)
  expect(apply(member, { revision: 6 })?.revision).toBe(7)
})

it('denies wrong actor, scope, missing or corrupted evidence and inactive grants', async () => {
  const { scope, host, member, second, other, first, history, apply, state, db } = await setup()
  expect(apply({ ...member, actorId: host.actorId })).toBeNull()
  expect(apply(member, { teamId: randomUUID() })).toBeNull()
  expect(apply(host, { taskId: 'missing' })).toBeNull()
  expect(apply(host, { deviceId: '0'.repeat(24) })).toBeNull()
  expect(apply(host, { operatorId: second.clientId } as Partial<LanOwnerCommand>)).toBeNull()
  expect(apply(host, { deviceId: null })).toBeNull()
  expect(other.recordLanOwner({ ...scope, organizationId: 'other' }, host, host, first)).toBeNull()
  for (const role of ['reviewer', 'admin', null] as const) {
    other.setProjectRole(scope, member, role)
    expect(apply(member)).toBeNull()
    expect(apply()).toBeNull()
  }
  other.setProjectRole(scope, member, 'member')
  expect(apply()?.revision).toBe(1)
  db.exec("UPDATE team_project_events SET request_id='corrupt' WHERE sequence=1")
  expect(apply()).toBeNull()
  expect(apply(host, { deviceId: null, revision: 1 })).toBeNull()
  other.setProjectRole(scope, host, 'member')
  expect(state()).toBeUndefined()
  expect(history()).toBeUndefined()
  expect(apply(host, { taskId: 'B', revision: 1 })).toBeNull()
})

it('rolls back a failed write and bounds history', async () => {
  const { db, host, history, apply, state } = await setup()
  db.exec(
    "CREATE TRIGGER fail_owner BEFORE INSERT ON lan_task_owners BEGIN SELECT RAISE(ABORT,'test'); END;"
  )
  expect(apply()).toBeNull()
  expect(state()?.revision).toBe(0)
  expect(history()?.entries).toHaveLength(0)
  db.exec('DROP TRIGGER fail_owner')
  for (let i = 0; i < 22; i++) {
    expect(apply(host, { revision: i, deviceId: i % 2 ? null : host.clientId })?.revision).toBe(
      i + 1
    )
  }
  expect(history()?.entries).toHaveLength(20)
  expect(history()?.hasMore).toBe(true)
  expect(history()?.entries.at(-1)?.revision).toBe(3)
})

it('rejects a partially restored assignment table', async () => {
  const { db, host, apply, state } = await setup()
  expect(apply()?.revision).toBe(1)
  db.exec('DELETE FROM lan_task_owners')
  expect(state()).toBeUndefined()
  expect(apply(host, { taskId: 'B', revision: 1 })).toBeNull()
})

it('limits active assignments, allowing a transfer at capacity and new claims after release', async () => {
  const { host, member, task, apply, state } = await setup()
  for (let i = 0; i < 64; i++) {
    const taskId = `work-${i}`
    task(taskId)
    expect(apply(host, { taskId, revision: i })?.revision).toBe(i + 1)
  }
  expect(state()?.assignments).toHaveLength(64)
  expect(apply(member, { revision: 64 })).toBeNull()
  expect(apply(host, { revision: 64, taskId: 'work-0', deviceId: host.clientId })?.revision).toBe(
    65
  )
  expect(apply(host, { revision: 65, taskId: 'work-0', deviceId: null })?.revision).toBe(66)
  expect(apply(member, { revision: 66 })?.assignments).toHaveLength(64)
})
