import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  extractTestDiagnostics,
  testDiagnosticReceiptLines
} from './devcrew-local-codex-test-diagnostics.mjs'
import { createCommandRunner, publishReport } from './devcrew-local-codex-runtime.mjs'
import { executeJournaledTask } from './devcrew-local-codex-journal.mjs'
import { diagnoseCompletedTask } from './devcrew-local-codex-recovery.mjs'

const path = 'src/renderer/src/store/project-source-volatile-facts.test.ts'
const json = () =>
  JSON.stringify({
    testResults: [
      {
        name: `E:\\private\\repo\\${path.replaceAll('/', '\\')}`,
        assertionResults: [
          {
            status: 'failed',
            fullName: 'retire rejects a delayed revision',
            failureMessages: ['AssertionError: expected PRIVATE_VALUE to equal SECRET_VALUE']
          },
          { status: 'passed', fullName: 'passing' }
        ]
      }
    ],
    padding: 'x'.repeat(5000)
  })

it('extracts failed tests before the local output tail loses the JSON header', async () => {
  const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
  const output = json()
  const error = await command('node', [
    '-e',
    'process.stdout.write(process.argv[1]);process.exitCode=1',
    output,
    'node_modules/vitest/vitest.mjs',
    path
  ]).catch((e) => e)
  expect(error.localOutput.length).toBeLessThanOrEqual(4000)
  expect(error.localOutput).not.toContain('retire rejects')
  expect(error.testDiagnostics).toEqual({
    evidence: 'structured',
    failures: [
      {
        path,
        test: 'retire rejects a delayed revision',
        assertion: 'AssertionError',
        check: 'equality expectation'
      }
    ]
  })
})

it('does not expose assertion values, absolute roots or unmatched source paths', () => {
  const details = extractTestDiagnostics(json(), [path])
  expect(JSON.stringify(details)).not.toMatch(/PRIVATE_VALUE|SECRET_VALUE|E:/)
  expect(extractTestDiagnostics(json(), ['src/other.test.ts']).evidence).toBe('unavailable')
  expect(extractTestDiagnostics('{partial').evidence).toBe('unavailable')
  expect(
    extractTestDiagnostics(
      JSON.stringify({ testResults: [{ name: path, assertionResults: [] }] }),
      [path]
    ).evidence
  ).toBe('unavailable')
})

it('bounds and sanitizes advisory titles, rejects traversal and only emits failed vitest evidence', () => {
  const step = {
    name: 'vitest',
    passed: false,
    testDiagnostics: {
      evidence: 'structured',
      failures: Array.from({ length: 20 }, () => ({
        path,
        test: `https://private.example E:\\private\\file sk-${'z'.repeat(40)}\n${'y'.repeat(500)}`,
        assertion: 'PRIVATE_VALUE'
      }))
    }
  }
  const body = testDiagnosticReceiptLines([step]).join('\n')
  expect(body).not.toMatch(/private.example|E:|zzzz|PRIVATE_VALUE/)
  expect(JSON.parse(body.slice(body.indexOf('{'))).failures).toHaveLength(5)
  expect(testDiagnosticReceiptLines([{ ...step, passed: true }])).toEqual([])
  expect(extractTestDiagnostics('FAIL src/../escape.test.ts > unsafe').evidence).toBe('unavailable')
})

it('diagnoses retained legacy tails without replay or modifying the original journal', async () => {
  const home = mkdtempSync(join(tmpdir(), 'test-diagnosis-'))
  try {
    const task = { id: 'failed-vitest', sha: 'a'.repeat(40), workerSha: 'b'.repeat(40) }
    const report = {
      version: 2,
      id: task.id,
      sha: task.sha,
      workerSha: task.workerSha,
      task: JSON.stringify(task),
      passed: false,
      steps: [
        {
          name: 'vitest',
          passed: false,
          output: `FAIL ${path} > retire > delayed revision\nAssertionError: PRIVATE_VALUE`,
          process: { exitCode: 1 }
        }
      ]
    }
    const result = await executeJournaledTask(home, task, task.workerSha, async () => report)
    const before = readFileSync(result.path, 'utf8')
    const diagnosis = diagnoseCompletedTask(home, task.id, task.sha)
    expect(diagnosis.steps[0].testDiagnostics).toEqual({
      evidence: 'legacy-tail',
      failures: [
        { path, test: 'retire > delayed revision', assertion: 'unavailable', check: 'unavailable' }
      ]
    })
    expect(readFileSync(result.path, 'utf8')).toBe(before)
    const command = vi.fn(async (_name, args, _cwd, input) =>
      args.includes('POST') ? JSON.parse(input).body : '[[]]'
    )
    const diagnostic = { id: 'diagnose-vitest', sha: task.sha, steps: [], passed: true, diagnosis }
    await publishReport(diagnostic, join(home, 'diagnostic.json'), command)
    const sent = command.mock.calls.find((call) => call[1].includes('POST'))[3]
    expect(sent).toContain('legacy-tail')
    expect(sent).not.toContain('PRIVATE_VALUE')
    expect(command.mock.calls.every((call) => call[0] === 'gh')).toBe(true)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

it('reports missing legacy evidence explicitly without claiming a root cause', () => {
  const body = testDiagnosticReceiptLines([{ name: 'vitest', passed: false }]).join('\n')
  expect(body).toContain('unavailable')
  expect(body).toContain('No automatic replay')
})
