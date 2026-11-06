import { expect, it } from 'vitest'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'

export function localReport() {
  const task = {
    id: 'local-qa',
    sha: 'a'.repeat(40),
    workerSha: 'b'.repeat(40),
    mode: 'qa',
    typecheck: 'deferred',
    publish: false,
    files: ['src/shared/example.ts']
  }
  return {
    version: 2,
    id: task.id,
    sha: task.sha,
    workerSha: task.workerSha,
    task: JSON.stringify(task),
    passed: false,
    outcome: 'LOCAL_READY',
    validation: 'pending',
    localChecksPassed: true,
    codex: { headSha: task.sha, successfulCommands: 1 },
    localValidation: {
      root: '/owned/worker',
      tree: 'c'.repeat(40),
      fingerprint: 'd'.repeat(64),
      paths: task.files
    },
    steps: [{ name: 'lint-0', passed: true }]
  }
}

it('distinguishes local readiness from both legacy full pass and failure', () => {
  expect(reportOutcome({ passed: true })).toBe('PASS')
  expect(reportOutcome({ passed: false })).toBe('FAIL')
  expect(reportOutcome(localReport())).toBe('LOCAL_READY')
})

it.each([
  { passed: true },
  { validation: 'complete' },
  { localChecksPassed: false },
  { codex: null },
  { pr: 'https://github.com/Guan21/devcrew-private/pull/999' },
  { typecheckCi: { runId: 1 } },
  { steps: [{ name: 'typecheck-ci', passed: true }] },
  { steps: [{ name: 'lint-0', passed: false }] },
  { localValidation: { tree: 'c'.repeat(40), fingerprint: 'd'.repeat(64), paths: [] } }
])('rejects forged local readiness %j', (change) => {
  expect(() => reportOutcome({ ...localReport(), ...change })).toThrow()
})

it('requires an artifact for a repair and refuses unknown result strings', () => {
  const report = localReport()
  report.task = JSON.stringify({ ...JSON.parse(report.task), mode: 'repair' })
  expect(() => reportOutcome(report)).toThrow()
  expect(() => reportOutcome({ ...localReport(), outcome: 'PASS' })).toThrow()
})
it('rejects a deferred report promoted to legacy PASS with its outcome field removed', () => {
  const report = localReport()
  delete report.outcome
  report.passed = true
  expect(() => reportOutcome(report)).toThrow(/cannot produce a full PASS/)
  report.passed = false
  expect(reportOutcome(report)).toBe('FAIL')
})
