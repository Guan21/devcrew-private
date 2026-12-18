import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'

type Host = Awaited<ReturnType<typeof startOfflineTeamProjectSessionHost>>
type Session = NonNullable<Awaited<ReturnType<Host['authenticate']>>>

function device(actorId: string, clientId: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const principal = { actorId, clientId }
  return {
    principal,
    register: (host: Host) => host.registerDevice(principal, publicKey),
    login: (host: Host, projectId: string) =>
      host.authenticate(projectId, principal, async (bytes) => sign(null, bytes, privateKey)),
    async start(host: Host, session: Session, projectId: string, taskId: string) {
      const result = await fetch(`${host.origin}/projects/${projectId}/publish`, {
        method: 'POST',
        redirect: 'error',
        headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          version: DEVELOPMENT_EVENT_VERSION,
          actor: { type: 'human', id: actorId },
          projectId,
          taskId,
          eventId: `start-${taskId}`,
          eventType: 'task.started',
          source: 'local',
          occurredAt: new Date().toISOString(),
          payload: {}
        })
      })
      await result.body?.cancel()
      return result.status
    }
  }
}

function follow(session: Session, projectId: string) {
  const controller = new AbortController()
  const watch = session.mapApproval.watchTeamMap!(projectId, controller.signal)
  if (!watch) {
    throw new Error('Expected an authorized project watch')
  }
  const updates = watch[Symbol.asyncIterator]()
  return {
    disconnect: () => controller.abort(),
    async expectClosed() {
      expect((await updates.next()).done).toBe(true)
    },
    async expectTasks(...expected: string[]) {
      // Concurrent publishes can share a page or arrive as two consecutive updates.
      let count = -1
      while (true) {
        const update = await updates.next()
        if (update.done || update.value.type !== 'map') {
          throw new Error('Project watch ended or reset unexpectedly')
        }
        const { snapshot, isCurrent } = update.value
        expect(isCurrent?.()).toBe(true)
        expect(snapshot.projectId).toBe(projectId)
        expect(snapshot.tasks.length).toBeGreaterThan(count)
        count = snapshot.tasks.length
        for (const task of snapshot.tasks) {
          expect(task.projectId).toBe(projectId)
          expect(expected).toContain(task.taskId)
          expect(task.lifecycle).toBe('started')
        }
        if (count >= expected.length) {
          expect(snapshot.tasks.map((task) => task.taskId).sort()).toEqual([...expected].sort())
          return isCurrent
        }
      }
    }
  }
}

it('isolates concurrent device watches across a project switch, reconnect, role removal and full restart', async ({
  onTestFinished
}) => {
  const directory = mkdtempSync(join(tmpdir(), 'team-devices-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'team.db')
  const a = { organizationId: 'org', teamId: 'engineering', projectId: 'project-a' }
  const b = { ...a, projectId: 'project-b' }
  const alice = device('alice', 'desktop')
  const bob = device('bob', 'laptop')
  const management = openOfflineTeamProjectJournal(path)
  let stale: Session
  try {
    for (const user of [alice, bob]) {
      management.setTeamMember(a, user.principal, true)
      management.setProjectRole(a, user.principal, 'member')
    }
    management.setProjectRole(b, alice.principal, 'member')
    const journal = openOfflineTeamProjectJournal(path)
    const host = await startOfflineTeamProjectSessionHost(journal)
    try {
      alice.register(host)
      bob.register(host)
      const [first, second] = await Promise.all([
        alice.login(host, a.projectId),
        bob.login(host, a.projectId)
      ])
      if (!first || !second) {
        throw new Error('Expected two independent sessions')
      }
      stale = second
      const left = follow(first, a.projectId)
      const right = follow(second, a.projectId)
      await Promise.all([left.expectTasks(), right.expectTasks()])
      expect(
        await Promise.all([
          alice.start(host, first, a.projectId, 'one'),
          bob.start(host, second, a.projectId, 'two')
        ])
      ).toEqual([201, 201])
      const [stillActive] = await Promise.all([
        left.expectTasks('one', 'two'),
        right.expectTasks('one', 'two')
      ])
      left.disconnect()
      await left.expectClosed()
      expect(stillActive?.()).toBe(false)
      expect(first.mapApproval.watchTeamMap!(b.projectId, new AbortController().signal)).toBeNull()
      expect(await alice.start(host, first, b.projectId, 'foreign')).toBe(403)
      expect(await bob.login(host, b.projectId)).toBeNull()
      const switched = (await alice.login(host, b.projectId))!
      const other = follow(switched, b.projectId)
      await other.expectTasks()
      expect(
        await Promise.all([
          bob.start(host, second, a.projectId, 'missed'),
          alice.start(host, switched, b.projectId, 'separate')
        ])
      ).toEqual([201, 201])
      await Promise.all([right.expectTasks('one', 'two', 'missed'), other.expectTasks('separate')])
      const resumed = follow(first, a.projectId)
      const isCurrent = await resumed.expectTasks('one', 'two', 'missed')
      const retired = resumed.expectClosed()
      management.setProjectRole(a, alice.principal, null)
      await retired
      expect(isCurrent?.()).toBe(false)
      expect(await alice.start(host, first, a.projectId, 'forbidden')).toBe(403)
      expect(await bob.start(host, second, a.projectId, 'after')).toBe(201)
      expect(await alice.start(host, switched, b.projectId, 'still-authorized')).toBe(201)
      await Promise.all([
        right.expectTasks('one', 'two', 'missed', 'after'),
        other.expectTasks('separate', 'still-authorized')
      ])
    } finally {
      await host.close()
      journal.close()
    }
  } finally {
    management.close()
  }

  const reopened = openOfflineTeamProjectJournal(path)
  const next = await startOfflineTeamProjectSessionHost(reopened)
  try {
    expect(await bob.start(next, stale, a.projectId, 'old-token')).toBe(401)
    expect(await bob.login(next, a.projectId)).toBeNull()
    alice.register(next)
    bob.register(next)
    expect(await alice.login(next, a.projectId)).toBeNull()
    const freshA = (await bob.login(next, a.projectId))!
    const freshB = (await alice.login(next, b.projectId))!
    await Promise.all([
      follow(freshA, a.projectId).expectTasks('one', 'two', 'missed', 'after'),
      follow(freshB, b.projectId).expectTasks('separate', 'still-authorized')
    ])
  } finally {
    await next.close()
    reopened.close()
  }
}, 15_000)
