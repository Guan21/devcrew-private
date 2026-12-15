import assert from 'node:assert/strict'
import test from 'node:test'
import { projectOutcome, publicCode, manifest, digest } from './harness-checks.mjs'
import { createHash } from 'node:crypto'
test('bind the fixture to the scheduled order and exact estimate', () => {
  assert.equal(createHash('sha256').update(JSON.stringify(manifest)).digest('hex'), digest)
  assert.deepEqual(
    manifest.tasks.map((t) => t.id),
    ['make', 'verify']
  )
  assert.equal(manifest.limits.estimate.maxUsdCents, 45)
})
test('require both worker receipts without exposing arbitrary input', () => {
  const row = {
    status: 'workers_succeeded',
    totalStarts: 2,
    totalEstimatedUsdCents: 60,
    acceptance: 'not_evaluated',
    taskCount: 2
  }
  assert.equal(projectOutcome(row), true)
  for (const patch of [
    { totalStarts: 3 },
    { acceptance: 'accepted' },
    { taskCount: 1 },
    { status: 'paused' },
    { totalEstimatedUsdCents: 45 }
  ]) {
    assert.equal(projectOutcome({ ...row, ...patch }), false)
  }
  for (const text of [
    'private text',
    'FAIL_CREATE_secret',
    'secret',
    'C:\\file',
    { code: 'DIALOG_TIMEOUT' }
  ]) {
    assert.equal(publicCode(text), null)
  }
  assert.equal(publicCode('DIALOG_TIMEOUT'), 'DIALOG_TIMEOUT')
})
