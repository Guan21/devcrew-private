import assert from 'node:assert/strict'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'

const { default: lab } = await import(
  pathToFileURL(join(process.env.RUNNER_TEMP, 'queue.cjs')).href
)
const tasks = ['A-API', 'A-UNIT', 'B-CLIENT', 'B-INTEGRATION'].map((taskId) => ({
  taskId,
  lifecycle: 'started',
  evidenceRefs: ['event-1']
}))
const snapshot = { projectId: 'lan-qa-pair', tasks }
const host = { mode: 'hosting', snapshot }
const member = { mode: 'connected', role: 'member', snapshot }
const cmd = (step, state, fields = {}) => lab.runQueue({ step, ...fields }, state, '127.0.0.1')

async function send(json) {
  for (let offset = 0; offset < json.length; offset += 192) {
    const data = json.slice(offset, offset + 192)
    const reply = await cmd('chunk', member, { offset, data })
    assert.equal(reply.received, offset + data.length)
  }
}

test(
  'confirm the complete transfer with a separate pin after the recipient clock catches up',
  { timeout: 15000 },
  async () => {
    await assert.rejects(cmd('serve', member))
    await cmd('serve', host)
    await cmd('fetch', member)
    const { json, pin } = await cmd('export', host)
    await assert.rejects(cmd('chunk', member, { offset: 1, data: 'bad' }))
    await assert.rejects(cmd('chunk', member, { offset: 0, data: 'x'.repeat(193) }))
    await send(json)
    const now = Date.now
    const lag = now() - Date.parse(JSON.parse(json).generatedAt) + 600
    try {
      Date.now = () => now() - lag
      assert.deepEqual(await cmd('import', member, { pin }), { validated: true, waited: true })
    } finally {
      Date.now = now
    }
    await assert.rejects(cmd('import', member, { pin }))
    await send(`${json} `)
    assert.deepEqual(await cmd('import', member, { pin }), { blocked: 'HANDOFF_DIGEST' })
    await send(json)
    assert.deepEqual(
      await cmd('import', { ...member, snapshot: { ...snapshot, projectId: 'other' } }, { pin }),
      { blocked: 'HANDOFF_REJECTED' }
    )
    await send(json)
    assert.deepEqual(await cmd('import', member, { pin }), { validated: true, waited: false })
  }
)
