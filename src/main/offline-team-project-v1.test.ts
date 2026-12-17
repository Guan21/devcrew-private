import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'

it('maps scoped v1 tasks into the durable Team stream without expanding publication rights', async () => {
  const path = mkdtempSync(join(tmpdir(), 'v1-team-'))
  const file = join(path, 'journal.db')
  const scope = { projectId: 'app', organizationId: 'org', teamId: 'backend' }
  const { projectId, teamId } = scope
  const who = { actorId: 'alice', clientId: 'laptop' }
  const key = generateKeyPairSync('ed25519')
  let journal = openOfflineTeamProjectJournal(file)
  async function connect() {
    journal.registerDevice(who, key.publicKey)
    const session = await journal.authenticateMember(
      projectId,
      who,
      async (bytes) => sign(null, bytes, key.privateKey),
      () => true
    )
    return session!.client
  }
  try {
    journal.setTeamMember(scope, who, true)
    journal.setProjectRole(scope, who, 'member')
    const member = await connect()
    const task = {
      schemaVersion: 1,
      projectId,
      teamId,
      taskId: 'Auth API',
      actor: { type: 'human', id: 'alice' },
      eventId: 'e1',
      timestamp: '2026-12-17T00:00:00Z',
      eventType: 'TASK_STARTED',
      summary: 'Started',
      payload: {}
    }
    for (const change of [
      { teamId: 'other' },
      { actor: { type: 'human', id: 'bob' } },
      { actor: { type: 'ci', id: 'alice' } },
      { projectId: 'other' },
      { payload: { body: 'raw' } },
      { schemaVersion: 2 },
      { eventType: 'PR_READY' },
      { evidenceRefs: [{ kind: 'test', id: 't' }] }
    ]) {
      expect(member.publish(projectId, { ...task, ...change })).toEqual({ status: 'invalid' })
    }
    const first = member.publish(projectId, task)
    expect(first).toMatchObject({
      status: 'accepted',
      sequence: 1,
      event: { eventType: 'task.started' }
    })
    expect(member.publish(projectId, { ...task, taskId: 'other' })).toEqual({
      status: 'request_conflict'
    })
    journal.close()
    journal = openOfflineTeamProjectJournal(file)
    const restored = await connect()
    expect(restored.publish(projectId, task)).toEqual({ ...first, status: 'duplicate' })
    const finish = {
      ...task,
      eventId: 'e2',
      eventType: 'TASK_STATUS_CHANGED',
      summary: 'Done',
      payload: { status: 'completed' }
    }
    expect(restored.publish(projectId, finish)).toMatchObject({ status: 'accepted', sequence: 2 })
    expect(restored.readMap(projectId)).toMatchObject({
      cursor: 2,
      snapshot: { tasks: [{ taskId: task.taskId, lifecycle: 'completed' }] }
    })
    journal.setProjectRole(scope, who, 'reviewer')
    expect(restored.publish(projectId, task)).toEqual({ status: 'denied' })
    expect((await connect()).publish(projectId, task)).toEqual({ status: 'denied' })
  } finally {
    journal.close()
    rmSync(path, { recursive: true, force: true })
  }
})
