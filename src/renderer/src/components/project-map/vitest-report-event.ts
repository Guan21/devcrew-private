import { z } from 'zod'
import { assertDevelopmentEvent } from '../../../../shared/development-event-schema'

const maxBytes = 4 * 1024 * 1024
const count = z.number().int().nonnegative()
const summary = z.object({
  success: z.boolean(),
  startTime: count.positive(),
  numTotalTests: count,
  numPassedTests: count,
  numFailedTests: count,
  numPendingTests: count,
  numTodoTests: count,
  numTotalTestSuites: count,
  numPassedTestSuites: count,
  numPendingTestSuites: count,
  numFailedTestSuites: count,
  testResults: z.array(z.unknown()).min(1).max(10000)
})
const suite = z.object({
  endTime: z.number().finite(),
  status: z.enum(['passed', 'failed']),
  assertionResults: z.array(z.unknown())
})
const assertion = z.object({ status: z.enum(['passed', 'failed', 'skipped', 'todo']) })

export async function readVitestReport(file: File) {
  if (file.size > maxBytes) {
    throw new Error('Report too large')
  }
  const bytes = await file.arrayBuffer()
  const report = summary.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)))
  const totals = { passed: 0, failed: 0, skipped: 0, todo: 0 }
  let failedFiles = 0
  let end = 0
  for (const raw of report.testResults) {
    const row = suite.parse(raw)
    const before = totals.failed
    for (const item of row.assertionResults) {
      totals[assertion.parse(item).status]++
    }
    if (row.endTime < report.startTime || (totals.failed > before && row.status !== 'failed')) {
      throw new Error('Inconsistent file result')
    }
    if (row.status === 'failed') {
      failedFiles++
    }
    end = Math.max(end, row.endTime)
  }
  const { passed, failed, skipped, todo } = totals
  // A suite may fail in setup or teardown without a failing test case.
  if (
    report.numTotalTests !== passed + failed + skipped + todo ||
    report.numPassedTests !== passed ||
    report.numFailedTests !== failed ||
    report.numPendingTests !== skipped ||
    report.numTodoTests !== todo ||
    report.numTotalTestSuites !==
      report.numFailedTestSuites + report.numPendingTestSuites + report.numPassedTestSuites ||
    report.numTotalTestSuites < report.testResults.length ||
    report.numFailedTestSuites < failedFiles ||
    report.success !== (report.numFailedTestSuites === 0) ||
    (report.success && report.numTotalTests === 0)
  ) {
    throw new Error('Inconsistent test summary')
  }
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const hash = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  const event = assertDevelopmentEvent({
    version: 1,
    eventType: 'test.completed',
    eventId: `vitest:${hash}`,
    projectId: `local-report:${hash}`,
    source: 'imported-vitest-json',
    actor: { type: 'system', id: 'local-report-import' },
    occurredAt: new Date(end).toISOString(),
    payload: {
      suite: 'Vitest',
      status: !report.success ? 'failed' : passed ? 'passed' : 'skipped',
      passed,
      failed,
      skipped: skipped + todo,
      metadata: { todo, failedSuites: report.numFailedTestSuites }
    }
  })
  if (event.eventType !== 'test.completed') {
    throw new Error('Unexpected event')
  }
  return event
}
