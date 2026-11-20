import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { startOfflineTeamProjectHttpHost } from './offline-team-project-http-host'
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
  let writerActive = true
  const writer = producer.connect((id) =>
    writerActive && id === projectId
      ? { projectId, actorId: 'alice', clientId: 'writer', canPublish: true }
      : undefined
  )
  let readerActive = true
  const subscriber = consumer.connect((id) =>
    readerActive && id === projectId
      ? { projectId, actorId: 'bob', clientId: 'reader', canPublish: false }
      : undefined
  )
  const clients = new Map([
    ['Bearer writer-test', writer],
    ['Bearer reader-test', subscriber]
  ])
  const authenticate = ({ headers }: { headers: { authorization?: string } }) =>
    clients.get(headers.authorization ?? '')
  let host: Awaited<ReturnType<typeof startOfflineTeamProjectHttpHost>> | undefined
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
    host = await startOfflineTeamProjectHttpHost(authenticate)
    const root = `${host.origin}/projects`
    const url = `${root}/${projectId}/events`
    const mapUrl = `${root}/${projectId}/map`
    const publishUrl = `${root}/${projectId}/publish`
    const read = (path: string, options?: RequestInit) => {
      const headers = new Headers(options?.headers)
      headers.set('Authorization', 'Bearer reader-test')
      return fetch(path, { ...options, headers })
    }
    const post = (body: string, path = publishUrl, token = 'writer-test') =>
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
    expect((await post(JSON.stringify(start), publishUrl, 'reader-test')).status).toBe(403)
    expect((await post(JSON.stringify(start), `${root}/project-b/publish`)).status).toBe(403)
    expect(
      (await post(JSON.stringify({ ...start, actor: { type: 'human', id: 'bob' } }))).status
    ).toBe(400)
    expect((await read(`${root}/project-b/map`)).status).toBe(403)
    const map = readFrames(await read(mapUrl))
    expect(await map.next()).toMatch(/^id: 0\nevent: project-map\ndata: .*"tasks":\[\]/)
    expect((await read(`${root}/project-b/events`)).status).toBe(403)
    expect((await read(url, { headers: { 'Last-Event-ID': '1.5' } })).status).toBe(400)
    expect((await read(url, { method: 'POST' })).status).toBe(405)
    const connected = await read(url)
    expect(connected.headers.get('content-type')).toBe('text/event-stream; charset=utf-8')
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

    const completed = await post(JSON.stringify(event(2, 'task.completed')))
    expect(completed.status).toBe(201)
    expect(await completed.json()).toMatchObject({ status: 'accepted', sequence: 2 })
    const resumed = readFrames(await read(url, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumed.next()).toMatch(
      /^id: 2\nevent: project-events\ndata: .*"eventType":"task.completed"/
    )
    const resumedMap = readFrames(await read(mapUrl, { headers: { 'Last-Event-ID': '1' } }))
    expect(await resumedMap.next()).toMatch(
      /^id: 2\nevent: project-map\ndata: .*"lifecycle":"completed"/
    )

    writerActive = false
    expect((await post(JSON.stringify(event(3, 'task.started')))).status).toBe(403)
    expect(subscriber.pull(projectId, 0)?.cursor).toBe(2)
    readerActive = false
    expect(await resumed.next()).toBe('event: retired\ndata: {}')
    expect(await resumed.next()).toBeNull()
    expect(await resumedMap.next()).toBe('event: retired\ndata: {}')
    expect(await resumedMap.next()).toBeNull()
    expect((await read(mapUrl)).status).toBe(403)
    expect((await read(url, { headers: { 'Last-Event-ID': '2' } })).status).toBe(403)
    readerActive = true
    const active = readFrames(await read(mapUrl))
    expect(await active.next()).toMatch(/^id: 2/)
    const pending = active.next()
    const close = host.close()
    expect(host.close()).toBe(close)
    await expect(pending).rejects.toThrow()
    await close
    host = await startOfflineTeamProjectHttpHost(authenticate)
    const restarted = readFrames(await read(`${host.origin}/projects/${projectId}/map`))
    expect(await restarted.next()).toMatch(/^id: 2.*$/m)
    await restarted.cancel()
  } finally {
    await host?.close()
    consumer.close()
    producer.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
