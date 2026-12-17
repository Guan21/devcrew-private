import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { TEAM_EVENT_TYPES } from '../shared/team-development-event'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'

it('replays all Team v1 reports across authenticated HTTP sessions and a full restart', async () => {
  const root = mkdtempSync(join(tmpdir(), 'team-report-'))
  const file = join(root, 'reports.sqlite')
  const scope = { projectId: 'project', teamId: 'team', organizationId: 'org' }
  const alice = { actorId: 'alice', clientId: 'laptop' }
  const bob = { actorId: 'bob', clientId: 'workstation' }
  let journal = openOfflineTeamProjectJournal(file)
  let host = await startOfflineTeamProjectSessionHost(journal)
  async function login(principal: typeof alice) {
    const pair = generateKeyPairSync('ed25519')
    host.registerDevice(principal, pair.publicKey)
    const session = await host.authenticate(scope.projectId, principal, async (bytes) =>
      sign(null, bytes, pair.privateKey)
    )
    const headers = {
      Authorization: `Bearer ${session!.token}`,
      'Content-Type': 'application/json'
    }
    return (body?: unknown, after = '0', project = scope.projectId) =>
      fetch(`${host.origin}/projects/${project}/observations`, {
        headers: { ...headers, 'Last-Event-ID': after },
        method: body === undefined ? 'GET' : 'POST',
        body: JSON.stringify(body)
      })
  }
  try {
    for (const who of [alice, bob]) {
      journal.setTeamMember(scope, who, true)
      journal.setProjectRole(scope, who, 'member')
    }
    const send = await login(alice)
    const read = await login(bob)
    const events = TEAM_EVENT_TYPES.map((eventType, i) => ({
      schemaVersion: 1,
      eventId: `obs-${i}`,
      eventType,
      teamId: 'team',
      projectId: 'project',
      actor: { type: i < 2 ? 'agent' : eventType === 'TEST_RESULT' ? 'ci' : 'human', id: 'alice' },
      ...(i < 2 ? { agent: { provider: i === 0 ? 'claude' : 'codex' } } : {}),
      timestamp: '2026-12-17T00:00:00Z',
      summary: 'Team observation',
      evidenceRefs: [{ kind: 'test', id: 'suite1' }],
      payload: eventType === 'TEST_RESULT' ? { passed: 3 } : {},
      correlationId: 'build1',
      idempotencyKey: `key-${i}`
    }))
    expect((await read(events[0])).status).toBe(400)
    expect((await send({ ...events[0], schemaVersion: 2 })).status).toBe(400)
    expect((await send({ ...events[0], payload: { text: 'a'.repeat(9000) } })).status).toBe(413)
    expect((await read(undefined, '-1')).status).toBe(400)
    expect((await read(undefined, '0', 'other')).status).toBe(403)
    for (const event of events) {
      expect((await send(event)).status).toBe(201)
    }
    expect((await send({ ...events[0], summary: 'changed' })).status).toBe(409)
    const entries = events.map((event, i) => ({ sequence: i + 1, event }))
    expect(await (await read()).json()).toEqual({ cursor: 17, hasMore: false, entries })
    await host.close()
    journal.close()
    journal = openOfflineTeamProjectJournal(file)
    host = await startOfflineTeamProjectSessionHost(journal)
    expect((await read()).status).toBe(401)
    const resumed = await login(bob)
    const restored = await login(alice)
    expect((await restored(events[0])).status).toBe(200)
    expect(await (await resumed(undefined, '8')).json()).toEqual({
      cursor: 17,
      hasMore: false,
      entries: entries.slice(8)
    })
    journal.setTeamMember(scope, bob, false)
    expect((await resumed()).status).toBe(403)
    expect((await resumed(events[0])).status).toBe(403)
  } finally {
    await host.close()
    journal.close()
    rmSync(root, { force: true, recursive: true })
  }
})
