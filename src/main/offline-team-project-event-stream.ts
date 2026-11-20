import { once } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { OfflineTeamProjectClient } from './offline-team-project-journal'

/** The local host routes the request and supplies a client bound to authenticated membership. */
export async function serveOfflineTeamProjectEvents(
  request: Pick<IncomingMessage, 'method' | 'headers'>,
  response: ServerResponse,
  client: OfflineTeamProjectClient,
  projectId: string
): Promise<void> {
  if (request.method !== 'GET') {
    response.writeHead(405, { Allow: 'GET' }).end()
    return
  }
  const cursor = request.headers['last-event-id'] ?? '0'
  if (
    typeof cursor !== 'string' ||
    !/^\d+$/.test(cursor) ||
    !Number.isSafeInteger(Number(cursor))
  ) {
    response.writeHead(400).end()
    return
  }
  const connection = new AbortController()
  const disconnect = () => connection.abort()
  response.once('close', disconnect)
  try {
    const events = client.subscribe(projectId, Number(cursor), connection.signal)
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
      const frame =
        entry.type === 'events'
          ? `id: ${entry.cursor}\nevent: project-events\ndata: ${JSON.stringify(entry)}\n\n`
          : 'event: retired\ndata: {}\n\n'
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
