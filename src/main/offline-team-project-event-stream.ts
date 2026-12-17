import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OfflineTeamProjectClient } from './offline-team-project-journal'

type StreamEntry = { type: 'events' | 'map'; cursor: number } | { type: 'retired' }
type BoundStream = AsyncIterable<StreamEntry> & { isCurrent: () => boolean; cursor?: number }

const maxEventBodyBytes = 8 * 1024

/** The local host supplies a client bound to this authenticated request. */
export async function serveOfflineTeamProjectPublish(
  request: IncomingMessage,
  response: ServerResponse,
  client: OfflineTeamProjectClient,
  projectId: string,
  kind: 'action' | 'observation' = 'action'
): Promise<void> {
  if (request.method !== 'POST') {
    response.writeHead(405, { Allow: 'POST' }).end()
    return
  }
  if (
    request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json'
  ) {
    response.writeHead(415, { Connection: 'close' }).end()
    return
  }
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of request.iterator({
      destroyOnReturn: false
    }) as AsyncIterable<Buffer>) {
      bytes += chunk.length
      if (bytes > maxEventBodyBytes) {
        response.writeHead(413, { Connection: 'close' }).end()
        return
      }
      chunks.push(chunk)
    }
  } catch (error) {
    if (request.destroyed || response.destroyed) {
      return
    }
    throw error
  }
  if (!request.complete || response.destroyed) {
    return
  }
  let payload: unknown
  try {
    payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    response.writeHead(400).end()
    return
  }
  const result =
    kind === 'observation'
      ? client.appendObservation(projectId, payload)
      : client.publish(projectId, payload)
  const status = {
    accepted: 201,
    duplicate: 200,
    denied: 403,
    invalid: 400,
    request_conflict: 409,
    review_conflict: 409
  }
  response
    .writeHead(status[result.status], {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    .end(JSON.stringify(result))
}

/** The local host routes the request and supplies a client bound to authenticated membership. */
export async function serveOfflineTeamProjectEvents(
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  response: ServerResponse,
  client: OfflineTeamProjectClient,
  projectId: string
): Promise<void> {
  const cursor = request.headers['last-event-id'] ?? '0'
  const resumeEvent = request.headers['x-devcrew-resume-event']
  if (resumeEvent !== undefined && typeof resumeEvent !== 'string') {
    response.writeHead(400).end()
    return
  }
  if (
    request.method === 'GET' &&
    (typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))
  ) {
    response.writeHead(400).end()
    return
  }
  await serveStream(request.method, response, (signal) =>
    client.subscribe(projectId, Number(cursor), signal, resumeEvent)
  )
}

/** Each Map connection starts with one current snapshot, then advances over the same event stream. */
export async function serveOfflineTeamProjectMap(
  request: Pick<IncomingMessage, 'method'>,
  response: ServerResponse,
  client: OfflineTeamProjectClient,
  projectId: string
): Promise<void> {
  await serveStream(request.method, response, (signal) => client.subscribeMap(projectId, signal))
}

async function serveStream(
  method: string | undefined,
  response: ServerResponse,
  subscribe: (signal: AbortSignal) => BoundStream | 'cursor_ahead' | 'cursor_mismatch' | null
): Promise<void> {
  if (method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end()
    return
  }
  const connection = new AbortController()
  const disconnect = () => connection.abort()
  response.once('close', disconnect)
  try {
    const events = subscribe(connection.signal)
    if (events === 'cursor_ahead' || events === 'cursor_mismatch') {
      response.writeHead(409, { 'Cache-Control': 'no-store' })
      return
    }
    if (!events) {
      response.writeHead(403)
      return
    }
    if (events.cursor !== undefined) {
      response.setHeader('X-DevCrew-Event-Cursor', String(events.cursor))
    }
    response.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store'
    })
    response.flushHeaders()
    for await (const entry of events) {
      if (connection.signal.aborted) {
        break
      }
      const eventName = entry.type === 'map' ? 'project-map' : 'project-events'
      const frame =
        entry.type === 'retired'
          ? null
          : `id: ${entry.cursor}\nevent: ${eventName}\ndata: ${JSON.stringify(entry)}\n\n`
      // A session or membership may retire while the async iterator hands off a frame.
      if (frame === null || !events.isCurrent()) {
        response.write('event: retired\ndata: {}\n\n')
        break
      }
      if (!response.write(frame)) {
        await once(response, 'drain', { signal: connection.signal })
      }
    }
  } catch (error) {
    if (!connection.signal.aborted) {
      throw error
    }
  } finally {
    response.removeListener('close', disconnect)
    response.end()
  }
}
