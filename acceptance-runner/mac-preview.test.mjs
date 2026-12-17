import assert from 'node:assert/strict'
import test from 'node:test'
import { digest } from './harness-checks.mjs'
import { assertPreview, requireMacRunner, assertHidden } from './mac-preview.mjs'
const plan = {
  ok: true,
  result: { digest, order: ['make', 'verify'], effect: 'preview', workersStarted: 0 }
}
test('accept only the offline two-step CLI preview', () => {
  assertPreview(plan)
  for (const patch of [
    { digest: '0'.repeat(64) },
    { order: ['verify', 'make'] },
    { workersStarted: 1 },
    { effect: 'run' }
  ]) {
    assert.throws(() => assertPreview({ ...plan, result: { ...plan.result, ...patch } }))
  }
  assert.throws(() => assertPreview({ ...plan, ok: false }))
})
test('reject visible, unrelated, unsandboxed or unpackaged window evidence', () => {
  const proof = { hidden: true, packaged: true, sandboxed: true, identity: true, isolated: true }
  assertHidden(proof)
  for (const field of Object.keys(proof)) {
    assert.throws(() => assertHidden({ ...proof, [field]: false }))
  }
})
test('ordinary shells cannot use the hosted desktop routine', () => {
  assert.throws(() => requireMacRunner({}))
})
