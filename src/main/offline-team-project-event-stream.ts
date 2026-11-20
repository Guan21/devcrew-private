import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OfflineTeamProjectClient } from './offline-team-project-journal'

type StreamEntry = { type: 'events' | 'map'; cursor: number } | { type: 'retired' }

/** The local host routes the request and supplies a client bound to authenticated membership. */
export async function serveOfflineTeamProjectEvents(
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  response: ServerResponse,
  client: OfflineTeamProjectClient,
  projectId: string
): Promise<void> {
  const cursor = request.headers['last-event-id'] ?? '0'
  if (
    request.method === 'GET' &&
    (typeof cursor !== 'string' || !/^\d+$/.test(cursor) || !Number.isSafeInteger(Number(cursor)))
  ) {
    response.writeHead(400).end()
    return
  }
  await serveStream(request.method, response, (signal) =>
    client.subscribe(projectId, Number(cursor), signal)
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
  subscribe: (signal: AbortSignal) => AsyncIterable<StreamEntry> | null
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
    if (!events) {
      response.writeHead(403)
      return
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
          ? 'event: retired\ndata: {}\n\n'
          : `id: ${entry.cursor}\nevent: ${eventName}\ndata: ${JSON.stringify(entry)}\n\n`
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
