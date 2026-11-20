import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import {
  serveOfflineTeamProjectEvents,
  serveOfflineTeamProjectMap
} from './offline-team-project-event-stream'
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

it('streams committed events to a second client, resumes over HTTP and retires revoked readers', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'offline-team-sse-'))
  const file = join(directory, 'events.db')
  const producer = openOfflineTeamProjectJournal(file)
  const consumer = openOfflineTeamProjectJournal(file)
  const projectId = 'project-a'
  const writer = producer.connect((id) =>
    id === projectId
      ? { projectId, actorId: 'alice', clientId: 'writer', canPublish: true }
      : undefined
  )
  let readerActive = true
  const subscriber = consumer.connect((id) =>
    readerActive && id === projectId
      ? { projectId, actorId: 'bob', clientId: 'reader', canPublish: false }
      : undefined
  )
  const server = createServer((req, res) => {
    const [requested = '', route] = req.url?.slice(1).split('/') ?? []
    const serve = route === 'map' ? serveOfflineTeamProjectMap : serveOfflineTeamProjectEvents
    void serve(req, res, subscriber, requested).catch(() => res.destroy())
  })
  const publish = (revision: number, eventType: 'task.started' | 'task.completed') =>
    writer.publish(projectId, {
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
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a local HTTP address')
    }
    const root = `http://127.0.0.1:${address.port}`
    const url = `${root}/${projectId}`
    const mapUrl = `${url}/map`
    expect((await fetch(`${root}/project-b/map`)).status).toBe(403)
    const map = readFrames(await fetch(mapUrl))
    expect(await map.next()).toMatch(/^id: 0\nevent: project-map\ndata: .*"tasks":\[\]/)
    expect((await fetch(`${root}/project-b`)).status).toBe(403)
    expect((await fetch(url, { headers: { 'Last-Event-ID': '1.5' } })).status).toBe(400)
    expect((await fetch(url, { method: 'POST' })).status).toBe(405)
    const connected = await fetch(url)
    expect(connected.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
    const first = readFrames(connected)
    expect(publish(1, 'task.started')).toMatchObject({ status: 'accepted', sequence: 1 })
    expect(await first.next()).toMatch(
      /^id: 1\nevent: project-events\ndata: .*"eventType":"task.started"/
    )
    expect(await map.next()).toMatch(/^id: 1\nevent: project-map\ndata: .*"lifecycle":"started"/)
    await first.cancel()
    await map.cancel()

    expect(publish(2, 'task.completed')).toMatchObject({ status: 'accepted', sequence: 2 })
    const resumed = readFrames(await fetch(url, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumed.next()).toMatch(
      /^id: 2\nevent: project-events\ndata: .*"eventType":"task.completed"/
    )
    const resumedMap = readFrames(await fetch(mapUrl, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumedMap.next()).toMatch(
      /^id: 2\nevent: project-map\ndata: .*"lifecycle":"completed"/
    )

    readerActive = false
    expect(publish(3, 'task.started')).toMatchObject({ status: 'accepted', sequence: 3 })
    expect(await resumed.next()).toBe('event: retired\ndata: {}')
    expect(await resumed.next()).toBeNull()
    expect(await resumedMap.next()).toBe('event: retired\ndata: {}')
    expect(await resumedMap.next()).toBeNull()
    expect((await fetch(mapUrl)).status).toBe(403)
    expect((await fetch(url, { headers: { 'Last-Event-ID': '2' } })).status).toBe(403)
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    consumer.close()
    producer.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
