import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import {
  serveOfflineTeamProjectEvents,
  serveOfflineTeamProjectMap,
  serveOfflineTeamProjectPublish
} from './offline-team-project-event-stream'
import type { OfflineTeamProjectClient } from './offline-team-project-journal'

const loopback = '127.0.0.1'
const projectRoute = /^\/projects\/([^/?#]+)\/(events|map|publish|audit|observations)$/

/** Return a bound client, null for denied membership, or undefined for unknown identity. */
export async function startOfflineTeamProjectHttpHost(
  authenticate: (
    request: IncomingMessage,
    projectId: string
  ) => OfflineTeamProjectClient | null | undefined
) {
  let authority = ''
  const server = createServer((request, response) => {
    void serve(request, response).catch(() => {
      if (response.headersSent) {
        response.destroy()
      } else {
        response.writeHead(500, { Connection: 'close' }).end()
      }
    })
  })

  async function serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.host !== authority) {
      response.writeHead(400, { Connection: 'close' }).end()
      return
    }
    const match = projectRoute.exec(request.url ?? '')
    if (!match) {
      response.writeHead(404, { Connection: 'close' }).end()
      return
    }
    let projectId: string
    try {
      projectId = decodeURIComponent(match[1])
    } catch {
      response.writeHead(400, { Connection: 'close' }).end()
      return
    }
    const client = authenticate(request, projectId)
    if (!client) {
      response
        .writeHead(client === null ? 403 : 401, {
          Connection: 'close',
          'Cache-Control': 'no-store'
        })
        .end()
      return
    }
    switch (match[2]) {
      case 'observations':
      case 'audit': {
        const observations = match[2] === 'observations'
        if (observations && request.method === 'POST') {
          return serveOfflineTeamProjectPublish(request, response, client, projectId, 'observation')
        }
        if (request.method !== 'GET') {
          response.writeHead(405, { Allow: observations ? 'GET, POST' : 'GET' }).end()
          return
        }
        const after = request.headers['last-event-id'] ?? '0'
        if (
          typeof after !== 'string' ||
          !/^\d+$/.test(after) ||
          !Number.isSafeInteger(Number(after))
        ) {
          response.writeHead(400).end()
          return
        }
        const rows = observations
          ? client.readObservations(projectId, Number(after))
          : client.readAudit(projectId, Number(after))
        response
          .writeHead(rows ? 200 : 403, {
            'Cache-Control': 'no-store',
            'Content-Type': 'application/json; charset=utf-8'
          })
          .end(rows ? JSON.stringify(rows) : undefined)
        return
      }
      case 'events':
        return serveOfflineTeamProjectEvents(request, response, client, projectId)
      case 'map':
        return serveOfflineTeamProjectMap(request, response, client, projectId)
      case 'publish':
        return serveOfflineTeamProjectPublish(request, response, client, projectId)
    }
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, loopback, () => {
      server.removeListener('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') {
    server.close()
    throw new Error('Expected an IP address for the offline Team host')
  }
  authority = `${loopback}:${address.port}`

  let closing: Promise<void> | undefined
  return {
    origin: `http://${authority}`,
    close(): Promise<void> {
      closing ??= new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
      return closing
    }
  }
}
