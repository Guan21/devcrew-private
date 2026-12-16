import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import { after, before, test } from 'node:test'
import { createServer } from './api.mjs'

const server = createServer()
before(async () => {
  assert.equal(server.listening, false)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
})
after(() => new Promise((resolve) => server.close(resolve)))

function send(body, method = 'POST', path = '/summary') {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        method,
        path,
        agent: false,
        headers: { 'Content-Type': 'application/json; charset=utf-8' }
      },
      (res) => {
        const chunks = []
        res.on('data', (chunk) => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            type: res.headers['content-type'],
            text: Buffer.concat(chunks).toString()
          })
        )
      }
    )
    req.on('error', reject)
    req.setTimeout(5000, () => req.destroy(new Error('API timed out')))
    if (Array.isArray(body)) {
      for (const chunk of body) {
        req.write(chunk)
      }
      req.end()
    } else {
      req.end(body)
    }
  })
}

async function check(body, status, expected) {
  const response = await send(body)
  assert.equal(response.status, status)
  assert.match(response.type, /^application\/json(?:;|$)/i)
  assert.deepEqual(JSON.parse(response.text), expected)
}
const invalid = (body) => check(body, 400, { error: 'invalid_tasks' })
const task = (id, status = 'open') => ({ id, status })
const tasks = Array.from({ length: 100 }, (_, i) =>
  task(String(i), ['done', 'open', 'review'][i % 3])
)

test('empty input array and mixed statuses, with extra fields ignored', async () => {
  await check('[]', 200, { total: 0, open: 0, review: 0, done: 0 })
  const rows = [
    task('A'),
    task('a'),
    task('x_8-'.repeat(8), 'review'),
    { ...task('1', 'done'), note: '漢字', extra: { status: 'review' } }
  ]
  await check(JSON.stringify(rows), 200, { total: 4, open: 2, review: 1, done: 1 })
})

test('accepts exactly 100 tasks, rejects 101', async () => {
  await check(JSON.stringify(tasks), 200, { total: 100, open: 33, review: 33, done: 34 })
  await invalid(JSON.stringify([...tasks, task('100')]))
})

test('rejects invalid roots, malformed JSON and non-object entries', async () => {
  for (const text of [
    '',
    ' ',
    '[',
    '[{},]',
    '{}',
    'null',
    'false',
    '"[]"',
    '42',
    '[null]',
    '[[]]',
    '[1]',
    '["a"]'
  ]) {
    await invalid(text)
  }
})

test('rejects missing fields, duplicate IDs and invalid field values', async () => {
  await invalid(JSON.stringify([task('same'), task('same', 'done')]))
  for (const id of [
    undefined,
    null,
    false,
    1,
    [],
    {},
    '',
    'a'.repeat(33),
    'a.b',
    'a ',
    'a\n',
    '日',
    'a/b'
  ]) {
    await invalid(JSON.stringify([task('valid'), task(id)]))
  }
  for (const status of [undefined, null, false, 1, {}, ['done'], '', 'Done', 'open ', 'other']) {
    await invalid(JSON.stringify([{ id: 'x', status }]))
  }
})

test('accepts valid UTF-8 split within a multibyte character, rejects invalid bytes', async () => {
  const prefix = Buffer.from('[{"id":"x","status":"review","note":"')
  const suffix = Buffer.from('"}]')
  const bytes = Buffer.from('漢')
  await check([prefix, bytes.subarray(0, 1), bytes.subarray(1), suffix], 200, {
    total: 1,
    open: 0,
    review: 1,
    done: 0
  })
  await invalid(Buffer.concat([prefix, Buffer.from([0xff]), suffix]))
})

test('enforces the 64 KiB byte limit on whole and chunked bodies', async () => {
  const base = JSON.stringify([{ ...task('limited'), note: '漢'.repeat(20000) }])
  const exact = Buffer.from(base.padEnd(base.length + 65536 - Buffer.byteLength(base)))
  assert.equal(exact.length, 65536)
  await check(exact, 200, { total: 1, open: 1, review: 0, done: 0 })
  assert.equal((await send(Buffer.concat([exact, Buffer.from(' ')]))).status, 413)
  assert.equal((await send([exact.subarray(0, 1024), exact.subarray(1024), ' '])).status, 413)
})

test('distinguishes wrong route from unsupported method', async () => {
  for (const method of ['GET', 'HEAD', 'PUT', 'DELETE', 'PATCH']) {
    assert.equal((await send(undefined, method)).status, 405)
  }
  for (const path of ['/', '/summary/', '/different']) {
    assert.equal((await send('[]', 'POST', path)).status, 404)
  }
})
