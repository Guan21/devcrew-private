// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { parseDevelopmentEventReplay } from '../../../../shared/development-event-schema'
import { readVitestReport } from './vitest-report-event'
import { LocalTestReport } from './LocalTestReport'

vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))
afterEach(cleanup)

const startTime = 1700000000000
const suite = {
  status: 'passed',
  endTime: startTime + 250.5,
  name: 'private-path',
  assertionResults: [{ status: 'passed', fullName: 'private-title' }]
}
const sample = {
  success: true,
  startTime,
  numTotalTests: 1,
  numFailedTests: 0,
  numPassedTests: 1,
  numPendingTests: 0,
  numTodoTests: 0,
  numTotalTestSuites: 1,
  numPassedTestSuites: 1,
  numPendingTestSuites: 0,
  numFailedTestSuites: 0,
  testResults: [suite]
}
const file = (input: unknown) => new File([JSON.stringify(input)], 'private-name.json')
const choose = (f: File) =>
  fireEvent.change(screen.getByLabelText('Choose Vitest JSON'), { target: { files: [f] } })

it('retains a replayable summary only, with a stable identity across repeat imports', async () => {
  const result = await readVitestReport(file(sample))
  expect(result).toMatchObject({
    version: 1,
    eventType: 'test.completed',
    source: 'imported-vitest-json',
    occurredAt: '2023-11-14T22:13:20.250Z',
    payload: { passed: 1, failed: 0, skipped: 0, status: 'passed' }
  })
  expect(JSON.stringify(result)).not.toMatch(/private-|taskId|sessionId|failureMessages/)
  expect(parseDevelopmentEventReplay(JSON.parse(JSON.stringify([result])))).toEqual({
    ok: true,
    events: [result]
  })
  expect(await readVitestReport(file(sample))).toEqual(result)
})
it('distinguishes all skipped, pending work and suite failures without inventing failed tests', async () => {
  const skipped = await readVitestReport(
    file({
      ...sample,
      numPassedTests: 0,
      numPendingTests: 1,
      numTodoTests: 1,
      numTotalTests: 2,
      testResults: [{ ...suite, assertionResults: [{ status: 'skipped' }, { status: 'todo' }] }]
    })
  )
  expect(skipped.payload).toMatchObject({
    status: 'skipped',
    passed: 0,
    failed: 0,
    skipped: 2,
    metadata: { todo: 1 }
  })
  const failed = await readVitestReport(
    file({
      ...sample,
      success: false,
      numFailedTestSuites: 1,
      numPassedTestSuites: 0,
      testResults: [{ ...suite, status: 'failed', message: 'private-stack' }]
    })
  )
  expect(failed.payload).toMatchObject({ status: 'failed', passed: 1, failed: 0 })
  expect(JSON.stringify(failed)).not.toContain('private-stack')
  expect(failed.eventId).not.toEqual(skipped.eventId)
})
it.each([
  { success: false },
  { numTotalTests: 0 },
  { numFailedTests: 1 },
  { numPassedTests: 2 },
  { numPassedTestSuites: 2 },
  { numFailedTestSuites: 1 },
  { testResults: [] },
  { testResults: [{ ...suite, status: 'failed' }] },
  { testResults: [{ ...suite, endTime: startTime - 1 }] },
  { testResults: [{ ...suite, assertionResults: [{ status: 'pending' }] }] }
])('rejects inconsistent or incomplete counts %#', async (patch) => {
  await expect(readVitestReport(file({ ...sample, ...patch }))).rejects.toThrow()
})
it('refuses oversized reports before reading and rejects malformed UTF-8', async () => {
  const bytes = vi.fn()
  await expect(
    readVitestReport({ size: 10_000_000, arrayBuffer: bytes } as unknown as File)
  ).rejects.toThrow()
  expect(bytes).not.toHaveBeenCalled()
  await expect(readVitestReport(new File([new Uint8Array([255])], 'bad.json'))).rejects.toThrow()
})
it('replaces the report, clears stale successes on invalid input and can forget a report', async () => {
  render(<LocalTestReport />)
  choose(file(sample))
  expect(await screen.findByText('Passed · 1')).toBeTruthy()
  choose(file({}))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByText('Passed · 1')).toBeNull()
  choose(
    file({
      ...sample,
      success: false,
      numFailedTestSuites: 1,
      numPassedTestSuites: 0,
      numPassedTests: 0,
      numFailedTests: 1,
      testResults: [
        {
          ...suite,
          status: 'failed',
          assertionResults: [{ status: 'failed', failureMessages: ['private-stack'] }]
        }
      ]
    })
  )
  expect(await screen.findByText('Failed · 1')).toBeTruthy()
  expect(document.body.textContent).not.toContain('private-')
  fireEvent.click(screen.getByRole('button', { name: 'Clear report' }))
  expect(screen.queryByText('Failed · 1')).toBeNull()
})
