import { expect, it } from 'vitest'
import { requireTestEvidence } from './test-evidence'
import type { Observation } from './worker-proof'
const command = 'node --test --test-reporter=tap orders.test.mjs'
const receipt = { command, exitCode: 0, passed: 4, failed: 0, outputSha256: 'a'.repeat(64) }
const check = (test: unknown) =>
  requireTestEvidence(`Run exactly once: ${command}. Record results.`, {
    worker: { modelEvidence: { test } }
  } as Observation)
it('requires a corresponding successful host TAP receipt when an exact command is specified', () => {
  check(receipt)
  for (const row of [
    undefined,
    { ...receipt, exitCode: 1 },
    { ...receipt, failed: 1 },
    { ...receipt, command: 'another' },
    { ...receipt, passed: 0 },
    { ...receipt, outputSha256: 'invalid' }
  ]) {
    expect(() => check(row)).toThrow('test_evidence')
  }
})
