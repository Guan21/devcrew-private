import { mkdtempSync, rmSync } from 'node:fs'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import {
  serveOfflineTeamProjectEvents,
  serveOfflineTeamProjectMap
} from './offline-team-project-event-stream'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'

function readFrames(response: Response) {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let buffered = ''
  return {
    async next() {
      while (!buffered.includes('\n\n')) {
        const { value, done } = await reader.read()
        if (done) {
          return null
        }
        buffered += decoder.decode(value, { stream: true })
      }
      const end = buffered.indexOf('\n\n')
      const frame = buffered.slice(0, end)
      buffered = buffered.slice(end + 2)
      return frame
    },
    cancel: () => reader.cancel()
  }
}

it.each([
  ['events', 'session'],
  ['events', 'membership'],
  ['map', 'session'],
  ['map', 'membership']
])('retires queued %s before writing after %s revocation', async (endpoint, reason) => {
  const directory = mkdtempSync(join(tmpdir(), 'offline-team-retire-'))
  const file = join(directory, 'events.db')
  const producer = openOfflineTeamProjectJournal(file)
  const consumer = openOfflineTeamProjectJournal(file)
  const socket = new Socket()
  try {
    const project = 'project-a'
    const principal = { actorId: 'alice', clientId: 'client' }
    producer.setMembership(project, principal, 'publish')
    const writer = producer.connectMember(project, principal)!
    const published = writer.publish(project, {
      version: DEVELOPMENT_EVENT_VERSION,
      eventId: 'request',
      eventType: 'task.started',
      occurredAt: '2026-11-21T00:00:00Z',
      projectId: project,
      taskId: 'task-a',
      actor: { type: 'human', id: principal.actorId },
      source: 'test-client',
      payload: {}
    })
    expect(published.status).toBe('accepted')
    let current = true
    const client = consumer.connectMember(project, principal, () => current)!
    const request = new IncomingMessage(socket)
    request.method = 'GET'
    const response = new ServerResponse(request)
    const write = vi.spyOn(response, 'write').mockReturnValue(true)
    const serve = endpoint === 'map' ? serveOfflineTeamProjectMap : serveOfflineTeamProjectEvents
    const pending = serve(request, response, client, project)
    // Revoke between the generator's first yield and the HTTP writer's continuation.
    if (reason === 'session') {
      current = false
    } else {
      producer.setMembership(project, principal, 'revoked')
      producer.setMembership(project, principal, 'publish')
    }
    await pending
    expect(write.mock.calls).toEqual([['event: retired\ndata: {}\n\n']])
    expect(response.writableEnded).toBe(true)
  } finally {
    socket.destroy()
    consumer.close()
    producer.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

it('streams committed events to a second client, resumes over HTTP and retires revoked readers', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'offline-team-sse-'))
  const file = join(directory, 'events.db')
  const producer = openOfflineTeamProjectJournal(file)
  let consumer = openOfflineTeamProjectJournal(file)
  const projectId = 'project-a'
  const writer = { actorId: 'alice', clientId: 'writer' }
  const reader = { actorId: 'bob', clientId: 'reader' }
  let host: Awaited<ReturnType<typeof startOfflineTeamProjectSessionHost>> | undefined
  const event = (revision: number, eventType: 'task.started' | 'task.completed') => ({
    version: DEVELOPMENT_EVENT_VERSION,
    eventId: `request-${revision}`,
    eventType,
    occurredAt: new Date(Date.UTC(2026, 10, 21, 0, revision)).toISOString(),
    projectId,
    taskId: 'task-a',
    actor: { type: 'human', id: 'alice' },
    source: 'test-client',
    payload: {}
  })

  try {
    producer.setMembership(projectId, writer, 'publish')
    producer.setMembership(projectId, reader, 'read')
    host = await startOfflineTeamProjectSessionHost(consumer)
    const writerSession = host.issue(projectId, writer)!
    let readerSession = host.issue(projectId, reader)!
    expect(host.issue('project-b', writer)).toBeNull()
    expect(host.issue(projectId, { ...reader, clientId: 'unregistered' })).toBeNull()
    const root = `${host.origin}/projects`
    const url = `${root}/${projectId}/events`
    const mapUrl = `${root}/${projectId}/map`
    const publishUrl = `${root}/${projectId}/publish`
    const read = (path: string, options?: RequestInit) => {
      const headers = new Headers(options?.headers)
      headers.set('Authorization', `Bearer ${readerSession.token}`)
      return fetch(path, { ...options, headers })
    }
    const post = (body: string, path = publishUrl, token = writerSession.token) =>
      fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body
      })
    expect((await fetch(mapUrl)).status).toBe(401)
    expect((await post('{}', publishUrl, 'unknown-test')).status).toBe(401)
    expect((await read(`${mapUrl}/extra`)).status).toBe(404)
    expect((await read(`${root}/%ZZ/map`)).status).toBe(400)
    expect((await read(publishUrl)).headers.get('allow')).toBe('POST')
    expect((await read(publishUrl, { method: 'POST', body: '{}' })).status).toBe(415)
    const start = event(1, 'task.started')
    expect((await post('{')).status).toBe(400)
    expect((await post(' '.repeat(8193))).status).toBe(413)
    expect((await post(JSON.stringify(start), publishUrl, readerSession.token)).status).toBe(403)
    expect((await post(JSON.stringify(start), `${root}/project-b/publish`)).status).toBe(403)
    expect(
      (await post(JSON.stringify({ ...start, actor: { type: 'human', id: 'bob' } }))).status
    ).toBe(400)
    expect((await read(`${root}/project-b/map`)).status).toBe(403)
    const map = readFrames(await read(mapUrl))
    expect(await map.next()).toMatch(/^id: 0\nevent: project-map\ndata: .*"tasks":\[\]/)
    expect((await read(`${root}/project-b/events`)).status).toBe(403)
    expect((await read(url, { headers: { 'Last-Event-ID': '1.5' } })).status).toBe(400)
    expect((await read(url, { headers: { 'Last-Event-ID': '1' } })).status).toBe(409)
    expect((await read(url, { method: 'POST' })).status).toBe(405)
    const connected = await read(url)
    expect(connected.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    expect(connected.headers.get('x-devcrew-event-cursor')).toBe('0')
    const first = readFrames(connected)
    const accepted = await post(JSON.stringify(start))
    expect(accepted.status).toBe(201)
    const recorded = await accepted.json()
    expect(recorded).toMatchObject({ status: 'accepted', sequence: 1 })
    const duplicate = await post(JSON.stringify(start))
    expect(duplicate.status).toBe(200)
    expect(await duplicate.json()).toMatchObject({
      status: 'duplicate',
      sequence: 1,
      event: recorded.event
    })
    expect((await post(JSON.stringify({ ...start, eventType: 'task.completed' }))).status).toBe(409)
    expect(await first.next()).toMatch(
      /^id: 1\nevent: project-events\ndata: .*"eventType":"task.started"/
    )
    expect(await map.next()).toMatch(/^id: 1\nevent: project-map\ndata: .*"lifecycle":"started"/)
    await first.cancel()
    await map.cancel()

    expect((await read(url, { headers: { 'Last-Event-ID': '2' } })).status).toBe(409)
    const resumeHeaders = { 'Last-Event-ID': '1', 'X-DevCrew-Resume-Event': recorded.event.eventId }
    const stale = await read(url, {
      headers: { ...resumeHeaders, 'X-DevCrew-Resume-Event': 'other-event' }
    })
    expect(stale.status).toBe(409)
    const current = await read(url, { headers: resumeHeaders })
    expect(current.headers.get('x-devcrew-event-cursor')).toBe('1')
    const caughtUp = readFrames(current)
    const completed = await post(JSON.stringify(event(2, 'task.completed')))
    expect(completed.status).toBe(201)
    expect(await completed.json()).toMatchObject({ status: 'accepted', sequence: 2 })
    expect(await caughtUp.next()).toMatch(/^id: 2\nevent: project-events/)
    await caughtUp.cancel()
    const resumed = readFrames(await read(url, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumed.next()).toMatch(
      /^id: 2\nevent: project-events\ndata: .*"eventType":"task.completed"/
    )
    const resumedMap = readFrames(await read(mapUrl, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumedMap.next()).toMatch(
      /^id: 2\nevent: project-map\ndata: .*"lifecycle":"completed"/
    )

    const originalWriter = producer.connectMember(projectId, writer)!
    producer.setMembership(projectId, writer, 'read')
    expect(originalWriter.pull(projectId, 0)).toBeNull()
    expect((await post(JSON.stringify(event(3, 'task.started')))).status).toBe(403)
    expect(consumer.connectMember(projectId, reader)?.pull(projectId, 0)?.cursor).toBe(2)

    producer.setMembership(projectId, reader, 'revoked')
    expect((await read(url, { headers: { 'Last-Event-ID': '3' } })).status).toBe(403)
    expect((await read(mapUrl)).status).toBe(403)
    expect((await read(url, { headers: { 'Last-Event-ID': '2' } })).status).toBe(403)
    producer.setMembership(projectId, reader, 'read')
    expect(await resumed.next()).toBe('event: retired\ndata: {}')
    expect(await resumed.next()).toBeNull()
    expect(await resumedMap.next()).toBe('event: retired\ndata: {}')
    expect(await resumedMap.next()).toBeNull()
    expect((await read(mapUrl)).status).toBe(403)
    readerSession = host.issue(projectId, reader)!
    const revoked = readFrames(await read(mapUrl))
    expect(await revoked.next()).toMatch(/^id: 2/)
    readerSession.revoke()
    expect(await revoked.next()).toBe('event: retired\ndata: {}')
    expect(await revoked.next()).toBeNull()
    expect((await read(mapUrl)).status).toBe(401)
    readerSession = host.issue(projectId, reader)!
    const active = readFrames(await read(mapUrl))
    expect(await active.next()).toMatch(/^id: 2/)
    const pending = active.next()
    const close = host.close()
    expect(host.close()).toBe(close)
    await expect(pending).rejects.toThrow()
    await close
    consumer.close()
    consumer = openOfflineTeamProjectJournal(file)
    expect(host.issue(projectId, reader)).toBeNull()
    host = await startOfflineTeamProjectSessionHost(consumer)
    const restartedMapUrl = `${host.origin}/projects/${projectId}/map`
    expect((await read(restartedMapUrl)).status).toBe(401)
    readerSession = host.issue(projectId, reader)!
    const restarted = readFrames(await read(restartedMapUrl))
    expect(await restarted.next()).toMatch(/^id: 2.*$/m)
    const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 16 * 60 * 1000)
    try {
      expect(await restarted.next()).toBe('event: retired\ndata: {}')
      expect(await restarted.next()).toBeNull()
      expect((await read(restartedMapUrl)).status).toBe(401)
    } finally {
      clock.mockRestore()
    }
  } finally {
    await host?.close()
    consumer.close()
    producer.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
