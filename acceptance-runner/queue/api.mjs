import { createServer as createHttpServer } from 'node:http'

const MAX_BYTES = 64 * 1024
const validId = /^[A-Za-z0-9_-]{1,32}$/
const statuses = new Set(['open', 'review', 'done'])

function countTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length > 100) {
    return null
  }
  const seen = new Set()
  const counts = { total: tasks.length, open: 0, review: 0, done: 0 }
  for (const task of tasks) {
    if (task === null || typeof task !== 'object' || Array.isArray(task)) {
      return null
    }
    const { id, status } = task
    if (typeof id !== 'string' || !validId.test(id) || seen.has(id) || !statuses.has(status)) {
      return null
    }
    seen.add(id)
    counts[status]++
  }
  return counts
}

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

export function createServer() {
  return createHttpServer((request, response) => {
    if (request.url.split('?', 1)[0] !== '/summary') {
      return send(response, 404, { error: 'not_found' })
    }
    if (request.method !== 'POST') {
      response.setHeader('Allow', 'POST')
      return send(response, 405, { error: 'method_not_allowed' })
    }

    const chunks = []
    let bytes = 0
    request.on('data', (chunk) => {
      if (response.writableEnded) {
        return
      }
      bytes += chunk.length
      if (bytes > MAX_BYTES) {
        send(response, 413, { error: 'payload_too_large' })
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      if (response.writableEnded) {
        return
      }
      let counts
      try {
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
        counts = countTasks(JSON.parse(text))
      } catch {
        counts = null
      }
      if (!counts) {
        return send(response, 400, { error: 'invalid_tasks' })
      }
      send(response, 200, counts)
    })
    request.on('error', () => response.destroy())
  })
}
