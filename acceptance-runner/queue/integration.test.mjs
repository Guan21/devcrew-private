import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as httpServer } from 'node:http'
import test from 'node:test'
import { createServer } from './api.mjs'
import { summarize, renderSummary } from './client.mjs'

async function local(t, server) {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
  )
  return `http://127.0.0.1:${server.address().port}`
}

const counts = { total: 7, open: 1, review: 2, done: 4 }
const tasks = ['open', 'review', 'review', 'done', 'done', 'done', 'done'].map((status, index) => ({
  id: `Item_-${index}`,
  status
}))

test('the client renders all four counts from the live summary endpoint', async (t) => {
  const origin = await local(t, createServer())
  const summary = await summarize(origin, [
    { ...tasks[0], note: '进度 <img src=x onerror=alert(1)>' },
    ...tasks.slice(1)
  ])
  assert.deepEqual(summary, counts)
  const html = renderSummary(summary)
  assert.equal(typeof html, 'string')
  assert.doesNotMatch(html, /<img|onerror|进度/i)
  const text = html.replace(/<[^>]+>/g, ' ')
  for (const label of ['Total', 'Open', 'Review', 'Done']) {
    assert.ok(text.includes(label))
  }
  assert.deepEqual(text.match(/\d+/g)?.sort(), ['1', '2', '4', '7'])
})

test('empty and full queues are valid across the client/server boundary', async (t) => {
  const origin = await local(t, createServer())
  assert.deepEqual(await summarize(origin, []), { total: 0, open: 0, review: 0, done: 0 })
  const full = Array.from({ length: 100 }, (_, i) => ({
    id: String(i).padStart(32, 'a'),
    status: 'review'
  }))
  assert.deepEqual(await summarize(origin, full), { total: 100, open: 0, review: 100, done: 0 })
  await assert.rejects(summarize(origin, [...full, tasks[0]]))
})

test('invalid input, duplicate IDs and oversized requests fail without poisoning later calls', async (t) => {
  const origin = await local(t, createServer())
  for (const bad of [
    null,
    {},
    [null],
    [{ status: 'open' }],
    [{ id: 'ok', status: 'Done' }],
    [{ id: 'a/b', status: 'open' }],
    [tasks[0], { ...tasks[0], status: 'review' }],
    [{ ...tasks[0], note: 'x'.repeat(65536) }]
  ]) {
    await assert.rejects(summarize(origin, bad))
  }
  assert.deepEqual(await summarize(origin, tasks), counts)
})

test('untrusted JSON cannot forge counts or inject markup into the renderer', async (t) => {
  let body
  const origin = await local(
    t,
    httpServer((req, res) => {
      req.resume()
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    })
  )
  for (body of [
    null,
    [],
    { total: 7, open: 1, review: 2 },
    { ...counts, total: 8 },
    { ...counts, total: 101, done: 98 },
    { ...counts, open: -1, done: 6 },
    { ...counts, open: 1.5, review: 1.5 },
    { ...counts, done: '4' },
    { ...counts, done: '<svg onload=alert(1)>' },
    { ...counts, total: Number.MAX_SAFE_INTEGER + 1, open: Number.MAX_SAFE_INTEGER + 1 }
  ]) {
    await assert.rejects(summarize(origin, tasks))
    assert.throws(() => renderSummary(body))
  }
})

test('a redirect is rejected before any second request, even to the same origin', async (t) => {
  const seen = []
  const origin = await local(
    t,
    httpServer((req, res) => {
      req.resume()
      seen.push([req.method, req.url])
      if (req.url === '/summary') {
        res.writeHead(307, { Location: '/other' }).end()
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(counts))
      }
    })
  )
  await assert.rejects(summarize(origin, tasks))
  assert.deepEqual(seen, [['POST', '/summary']])
})

test('the client rejects non-success responses and malformed JSON', async (t) => {
  let code = 503
  const origin = await local(
    t,
    httpServer((req, res) => {
      req.resume()
      res
        .writeHead(code, { 'Content-Type': 'application/json' })
        .end(code === 503 ? JSON.stringify(counts) : '{"total":')
    })
  )
  await assert.rejects(summarize(origin, tasks))
  code = 200
  await assert.rejects(summarize(origin, tasks))
})
