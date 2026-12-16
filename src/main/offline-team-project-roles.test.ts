import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'

const scope = { organizationId: 'org', teamId: 'engineering', projectId: 'project' }
const { projectId } = scope
function identity(actorId: string) {
  const keys = generateKeyPairSync('ed25519')
  return {
    who: { actorId, clientId: `${actorId}-laptop` },
    publicKey: keys.publicKey,
    sign: async (message: Uint8Array) => sign(null, message, keys.privateKey)
  }
}
function event(id: string, actorId: string, type: string, taskId = 'task') {
  return {
    version: DEVELOPMENT_EVENT_VERSION,
    projectId,
    taskId,
    eventId: id,
    eventType: type,
    actor: { type: 'human', id: actorId },
    source: 'local',
    occurredAt: '2026-12-13T00:00:00Z',
    payload: type.startsWith('review.')
      ? { provider: 'team', reviewId: 'review-1', status: type.slice(7) }
      : {}
  }
}

it.each(['retired', 'closed'])('does not record a login %s while signing', async (reason) => {
  const dir = mkdtempSync(join(tmpdir(), 'team-signing-'))
  const journal = openOfflineTeamProjectJournal(join(dir, 'journal.db'))
  const host = await startOfflineTeamProjectSessionHost(journal)
  try {
    const user = identity('member')
    journal.setTeamMember(scope, user.who, true)
    journal.setProjectRole(scope, user.who, 'member')
    host.registerDevice(user.who, user.publicKey)
    const signing = Promise.withResolvers<Uint8Array>()
    const response = Promise.withResolvers<Uint8Array>()
    const signLater = (bytes: Uint8Array) => {
      signing.resolve(bytes)
      return response.promise
    }
    let current = true
    const result =
      reason === 'closed'
        ? host.authenticate(projectId, user.who, signLater)
        : journal.authenticateMember(projectId, user.who, signLater, () => current)
    const challenge = await signing.promise
    current = false
    if (reason === 'closed') {
      await host.close()
    }
    response.resolve(await user.sign(challenge))
    expect(await result).toBeNull()
    expect(journal.describeMembership(projectId, user.who)?.lastSeenAt).toBeNull()
  } finally {
    await host.close()
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('rejects a stale login and commits the event, review and audit together', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'team-atomic-'))
  const file = join(dir, 'db')
  const journal = openOfflineTeamProjectJournal(file)
  const admin = new DatabaseSync(file)
  const lead = identity('lead')
  try {
    journal.setTeamMember(scope, lead.who, true)
    journal.setProjectRole(scope, lead.who, 'tech-lead')
    const unregister = journal.registerDevice(lead.who, lead.publicKey)
    const stale = await journal.authenticateMember(
      projectId,
      lead.who,
      async (bytes) => {
        journal.setProjectRole(scope, lead.who, 'member')
        journal.setProjectRole(scope, lead.who, 'tech-lead')
        return lead.sign(bytes)
      },
      () => true
    )
    expect(stale).toBeNull()
    expect(journal.describeMembership(projectId, lead.who)?.lastSeenAt).toBeNull()
    const { client } = (await journal.authenticateMember(
      projectId,
      lead.who,
      lead.sign,
      () => true
    ))!
    expect(client.publish(projectId, event('start', 'lead', 'task.started')).status).toBe(
      'accepted'
    )
    admin.exec(
      "CREATE TRIGGER fail_audit BEFORE INSERT ON team_project_audit BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END"
    )
    const review = event('request', 'lead', 'review.requested')
    expect(() => client.publish(projectId, review)).toThrow('audit unavailable')
    expect(client.pull(projectId, 1)?.entries).toEqual([])
    admin.exec('DROP TRIGGER fail_audit')
    const accepted = client.publish(projectId, review)
    expect(accepted).toMatchObject({ status: 'accepted', sequence: 2 })
    expect(client.publish(projectId, review)).toEqual({ ...accepted, status: 'duplicate' })
    expect(client.pull(projectId, 1)?.entries).toHaveLength(1)
    admin.exec(
      "UPDATE team_project_events SET event_json=json_set(event_json, '$.payload.reviewId', 'different') WHERE sequence=2"
    )
    expect(() => client.pull(projectId, 1)).toThrow('does not match')
    expect(() => client.publish(projectId, review)).toThrow('does not match')
    unregister()
    expect(client.readMap(projectId)).toBeNull()
    expect(client.publish(projectId, review).status).toBe('denied')
  } finally {
    admin.close()
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('keeps committed order across skewed clocks and records scoped role administration', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'team-order-'))
  const file = join(dir, 'events.db')
  const journal = openOfflineTeamProjectJournal(file)
  const actor = identity('member'),
    admin = identity('admin')
  try {
    for (const user of [actor, admin]) {
      journal.setTeamMember(scope, user.who, true)
      journal.registerDevice(user.who, user.publicKey)
    }
    journal.setProjectRole(scope, admin.who, 'admin')
    const { client: manager } = (await journal.authenticateMember(
      projectId,
      admin.who,
      admin.sign,
      () => true
    ))!
    expect(manager.setRole(projectId, actor.who, 'member')).toBe(true)
    const { client } = (await journal.authenticateMember(
      projectId,
      actor.who,
      actor.sign,
      () => true
    ))!
    expect(client.setRole(projectId, actor.who, 'tech-lead')).toBe(false)
    expect(client.readAccessAudit(projectId)).toBeNull()
    expect(
      client.publish(projectId, {
        ...event('1', 'member', 'task.started'),
        occurredAt: '2099-01-01T00:00:00Z'
      }).status
    ).toBe('accepted')
    expect(client.publish(projectId, event('2', 'member', 'task.completed')).status).toBe(
      'accepted'
    )
    expect(client.readMap(projectId)?.snapshot.tasks[0]?.lifecycle).toBe('completed')
    expect(manager.setRole(projectId, actor.who, 'admin')).toBe(false)
    expect(manager.setRole(projectId, actor.who, null)).toBe(true)
    expect(client.readMap(projectId)).toBeNull()
    expect(manager.readAccessAudit(projectId)?.slice(-2)).toMatchObject([
      { ...scope, ...admin.who, subjectActorId: 'member', grantedRole: 'member' },
      { ...scope, ...admin.who, subjectActorId: 'member', grantedRole: null }
    ])
  } finally {
    journal.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

it('checks device proof, team and project rights, reviewer separation and durable audit over real HTTP', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'team-roles-'))
  const path = join(dir, 'journal.db')
  const management = openOfflineTeamProjectJournal(path)
  const journal = openOfflineTeamProjectJournal(path)
  const host = await startOfflineTeamProjectSessionHost(journal)
  try {
    const member = identity('alice'),
      reviewer = identity('bob'),
      lead = identity('carol'),
      admin = identity('dan')
    for (const [user, role] of [
      [member, 'member'],
      [reviewer, 'reviewer'],
      [lead, 'tech-lead'],
      [admin, 'admin']
    ] as const) {
      management.setTeamMember(scope, user.who, true)
      management.setProjectRole(scope, user.who, role)
      host.registerDevice(user.who, user.publicKey)
    }
    expect(host.issue(projectId, member.who)).toBeNull()
    expect(journal.connectMember(projectId, member.who)).toBeNull()
    expect(await host.authenticate(projectId, member.who, lead.sign)).toBeNull()
    expect(await host.authenticate('unrelated', member.who, member.sign)).toBeNull()
    expect(
      journal.connect(() => ({ ...member.who, projectId, canPublish: true })).pull(projectId, 0)
    ).toBeNull()
    const login = (user: ReturnType<typeof identity>) =>
      host.authenticate(projectId, user.who, user.sign)
    const a = (await login(member))!,
      b = (await login(reviewer))!,
      c = (await login(lead))!,
      d = (await login(admin))!
    const url = `${host.origin}/projects/project/`
    const request = (token: string, path: string, body?: unknown) =>
      fetch(url + path, {
        method: body ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined
      })
    const send = (token: string, body: unknown) => request(token, 'publish', body)
    const task = event('a1', 'alice', 'task.started')
    const start = event('c1', 'carol', 'review.requested')
    const finish = event('b1', 'bob', 'review.completed')
    expect((await send(a.token, { ...task, actor: { type: 'human', id: 'carol' } })).status).toBe(
      400
    )
    expect((await send(a.token, task)).status).toBe(201)
    expect((await send(a.token, task)).status).toBe(200)
    expect((await send(a.token, event('a2', 'alice', 'review.requested'))).status).toBe(403)
    expect((await send(b.token, finish)).status).toBe(409)
    expect((await send(c.token, start)).status).toBe(201)
    expect((await send(c.token, start)).status).toBe(200)
    expect((await send(c.token, event('c2', 'carol', 'review.completed'))).status).toBe(403)
    expect((await send(b.token, { ...finish, taskId: 'other' })).status).toBe(409)
    expect((await send(b.token, finish)).status).toBe(201)
    expect((await send(b.token, finish)).status).toBe(200)
    expect((await send(b.token, { ...finish, eventId: 'b2' })).status).toBe(409)
    expect((await request(a.token, 'audit')).status).toBe(403)
    const audit = await request(d.token, 'audit')
    expect(audit.status).toBe(200)
    const records = await audit.json()
    expect(records).toMatchObject([
      { ...scope, ...member.who, role: 'member', action: 'task.started', sequence: 1 },
      { ...scope, ...lead.who, role: 'tech-lead', action: 'review.requested', sequence: 2 },
      { ...scope, ...reviewer.who, role: 'reviewer', action: 'review.completed', sequence: 3 }
    ])
    expect(JSON.stringify(records)).not.toContain(a.token)
    expect(Object.keys(records[0]).sort()).toEqual([
      'action',
      'actorId',
      'clientId',
      'eventId',
      'organizationId',
      'projectId',
      'recordedAt',
      'role',
      'sequence',
      'teamId'
    ])
    const watch = a.mapApproval.watchTeamMap!(projectId, new AbortController().signal)![
      Symbol.asyncIterator
    ]()
    expect((await watch.next()).value).toMatchObject({
      snapshot: { tasks: [{ reviews: { requested: 0, completed: 1 } }] }
    })
    const pending = watch.next()
    management.setTeamMember(scope, member.who, false)
    management.setTeamMember(scope, member.who, true)
    expect((await pending).done).toBe(true)
    expect((await request(a.token, 'events')).status).toBe(403)
    expect((await send(a.token, task)).status).toBe(403)
    expect((await login(member))?.token).not.toBe(a.token)
    management.setProjectRole(scope, admin.who, 'member')
    expect((await request(d.token, 'audit')).status).toBe(403)
    expect(management.describeMembership(projectId, member.who)?.lastSeenAt).toBeGreaterThan(0)
    const reopened = openOfflineTeamProjectJournal(path)
    try {
      management.setProjectRole(scope, admin.who, 'admin')
      reopened.registerDevice(admin.who, admin.publicKey)
      const verified = await reopened.authenticateMember(
        projectId,
        admin.who,
        admin.sign,
        () => true
      )
      expect(verified?.client.readAudit(projectId)).toEqual(records)
    } finally {
      reopened.close()
    }
  } finally {
    await host.close()
    journal.close()
    management.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
