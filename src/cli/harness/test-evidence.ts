import { requireProof, type Observation } from './worker-proof'

export function requireTestEvidence(spec: string, observed: Observation) {
  const expected = spec.match(/\bnode --test --test-reporter=tap [a-zA-Z0-9_-][\w.-]*\.[cm]?js\b/g)
  if (!expected) {
    return
  }
  const test = observed.worker.modelEvidence?.test
  requireProof(
    test &&
      expected.every((command) => command === test.command) &&
      test.exitCode === 0 &&
      Number.isSafeInteger(test.passed) &&
      test.passed > 0 &&
      test.failed === 0 &&
      /^[a-f0-9]{64}$/.test(test.outputSha256),
    'test_evidence'
  )
}
