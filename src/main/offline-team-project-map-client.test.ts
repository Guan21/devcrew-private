import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type RequestListener, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { serveOfflineTeamProjectEvents } from './offline-team-project-event-stream'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'
import { createOfflineTeamMapWatch } from './offline-team-project-map-client'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'

const projectId = 'project/a'
const member = { actorId: 'alice', clientId: 'A' }
function event(taskId: string) {
  return {
    version: DEVELOPMENT_EVENT_VERSION,
    projectId,
    taskId,
    eventId: `request-${taskId}`,
    eventType: 'task.started',
    occurredAt: '2026-12-13T01:00:00Z',
    actor: { type: 'human', id: member.actorId },
    source: 'test',
    payload: {}
  }
}

async function openTestStream(handler: RequestListener) {
  const server = createServer(handler)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Expected a loopback server')
  }
  const lifetime = new AbortController()
  const watch = createOfflineTeamMapWatch({
    origin: `http://127.0.0.1:${address.port}`,
    projectId,
    token: 'local-test',
    lifetime: lifetime.signal,
    current: () => true
  })
  const stream = watch(projectId, lifetime.signal)![Symbol.asyncIterator]()
  return {
    next: () => stream.next(),
    close: async () => {
      lifetime.abort()
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}

it.each(['shorter', 'replacement', 'resume'])(
  'resynchronizes a %s journal after losing the connection',
  async (mode) => {
    const directory = mkdtempSync(join(tmpdir(), 'team-resume-'))
    const first = openOfflineTeamProjectJournal(join(directory, 'first.db'))
    const second = openOfflineTeamProjectJournal(join(directory, 'second.db'))
    for (const journal of [first, second]) {
      journal.setMembership(projectId, member, 'publish')
    }
    const original = first.connectMember(projectId, member)!
    const replacement = second.connectMember(projectId, member)!
    expect(original.publish(projectId, event('old')).status).toBe('accepted')
    const cursors: string[] = []
    let connection: ServerResponse
    let client = original
    const stream = await openTestStream((request, response) => {
      cursors.push(String(request.headers['last-event-id']))
      connection = response
      void serveOfflineTeamProjectEvents(request, response, client, projectId)
    })
    try {
      expect((await stream.next()).value).toMatchObject({
        type: 'map',
        snapshot: { tasks: [{ taskId: 'old' }] }
      })
      if (mode !== 'resume') {
        client = replacement
      }
      if (mode !== 'shorter') {
        expect(client.publish(projectId, event('new')).status).toBe('accepted')
      }
      connection!.destroy()
      expect((await stream.next()).value).toEqual({ type: 'reset' })
      expect((await stream.next()).value).toMatchObject({
        type: 'map',
        snapshot: client.readMap(projectId)!.snapshot
      })
      expect(cursors).toEqual(mode === 'resume' ? ['0', '1'] : ['0', '1', '0'])
      expect(client.publish(projectId, event('live')).status).toBe('accepted')
      expect((await stream.next()).value).toMatchObject({
        type: 'map',
        snapshot: client.readMap(projectId)!.snapshot
      })
    } finally {
      await stream.close()
      first.close()
      second.close()
      rmSync(directory, { recursive: true, force: true })
    }
  }
)

it('replays multiple pages atomically and binds a read-only approval to one live session', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'team-map-'))
  const journal = openOfflineTeamProjectJournal(join(directory, 'team.db'))
  const host = await startOfflineTeamProjectSessionHost(journal)
  try {
    expect(host.issue(projectId, member)).toBeNull()
    journal.setMembership(projectId, member, 'publish')
    const writer = journal.connectMember(projectId, member)!
    for (let i = 0; i < 101; i++) {
      expect(writer.publish(projectId, event(`日本語\u2028行\u2029${i}`)).status).toBe('accepted')
    }
    const session = host.issue(projectId, member)!
    const { mapApproval: approval } = session
    const signal = new AbortController().signal
    const listener = vi.fn()
    approval.subscribeInvalidation!(listener)
    expect(approval.readExportSelection()).toBeNull()
    expect(approval.readImportSelection()).toBeNull()
    expect(approval.watchTeamMap!('other', signal)).toBeNull()
    const updates = approval.watchTeamMap!(projectId, signal)![Symbol.asyncIterator]()
    const first = await updates.next()
    expect(first.value).toMatchObject({ type: 'map', snapshot: { summary: { total: 101 } } })
    const pending = updates.next()
    session.revoke()
    expect(listener).toHaveBeenCalledOnce()
    expect(first.value.isCurrent()).toBe(false)
    expect((await pending).done).toBe(true)
    expect(approval.watchTeamMap!(projectId, signal)).toBeNull()
  } finally {
    await host.close()
    journal.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('clears and retries a stalled handshake, then cancels the open stream', async () => {
  let requests = 0
  const stream = await openTestStream((_req, response) => {
    if (++requests === 2) {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-devcrew-event-cursor': '0'
      })
      response.flushHeaders()
    }
  })
  try {
    expect((await stream.next()).value).toEqual({ type: 'reset' })
    expect((await stream.next()).value).toMatchObject({ type: 'map', snapshot: { tasks: [] } })
  } finally {
    await stream.close()
  }
}, 12000)

it.each([401, 403, 409, 302])('stops on HTTP %s at the initial cursor', async (status) => {
  let requests = 0
  const stream = await openTestStream((_req, response) => {
    requests++
    response.writeHead(status, { Location: '/other' }).end()
  })
  try {
    expect((await stream.next()).done).toBe(true)
    expect(requests).toBe(1)
  } finally {
    await stream.close()
  }
})

it.each(['foreign', 'gap', 'agent', 'invalid', 'retired'])(
  'never projects %s data',
  async (mode) => {
    const stream = await openTestStream((_req, response) => {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'x-devcrew-event-cursor': '1'
      })
      const record = {
        ...event('task'),
        eventId: '00000000-0000-4000-8000-000000000001',
        source: 'offline-team-journal',
        projectId: mode === 'foreign' ? 'other' : projectId,
        actor: { type: mode === 'agent' ? 'agent' : 'human', id: 'alice' }
      }
      const data = {
        type: 'events',
        cursor: 1,
        hasMore: false,
        entries: [{ sequence: mode === 'gap' ? 2 : 1, event: record }]
      }
      if (mode === 'retired') {
        response.end('event: retired\ndata: {}\n\n')
        return
      }
      response.end(
        `id: 1\nevent: project-events\ndata: ${mode === 'invalid' ? '{}' : JSON.stringify(data)}\n\n`
      )
    })
    try {
      expect((await stream.next()).done).toBe(true)
    } finally {
      await stream.close()
    }
  }
)
