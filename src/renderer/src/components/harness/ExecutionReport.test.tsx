// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { buildHarness } from '../../../../shared/harness/builder'
import { ExecutionReportPanel } from './ExecutionReport'

let root: Root
let plan: DesktopPlan
let parent: HTMLDivElement
let receipt: string
const save = vi.fn()
beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('api', { fs: { saveDownloadedFile: save } })
  parent = document.createElement('div')
  root = createRoot(parent)
  plan = await desktopPlan(
    JSON.stringify(
      buildHarness({ agent: 'codex', goal: 'private-goal', acceptance: 'private-acceptance' })
    )
  )
  receipt = JSON.stringify({
    ok: true,
    result: {
      status: 'workers_succeeded',
      digest: plan.digest,
      run: 'run_a',
      worktree: 'identity:wt2:local:demo',
      maxParallel: 1,
      executionDigest: 'e'.repeat(64),
      resumeDigest: 'f'.repeat(64),
      tasks: plan.order.map((id, i) => ({
        id,
        taskId: `task_${i}`,
        dispatchId: `ctx_${i}`,
        state: 'succeeded'
      }))
    }
  })
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  save.mockReset()
})
function btn(label: string) {
  return [...parent.querySelectorAll('button')].find((b) => b.textContent?.includes(label))
}
it('exports only on request, distinguishes imported data and rejects mismatches', async () => {
  act(() => root.render(<ExecutionReportPanel plan={plan} receipt={receipt} />))
  expect(parent.textContent).toContain('Imported')
  expect(save).not.toHaveBeenCalled()
  save.mockResolvedValue({ canceled: true })
  await act(async () => btn('Markdown')!.click())
  expect(save.mock.calls[0][0].content).toContain('# DevCrew Harness')
  await act(async () => btn('JSON')!.click())
  const report = JSON.parse(save.mock.calls[1][0].content)
  expect(report).toMatchObject({
    completed: 3,
    source: 'imported_receipt',
    acceptance: 'not_evaluated'
  })
  expect(JSON.stringify(report)).not.toMatch(/private-|resumeDigest|sessionId/)
  act(() =>
    root.render(
      <ExecutionReportPanel plan={plan} receipt={receipt.replace(plan.digest, 'c'.repeat(64))} />
    )
  )
  expect(btn('JSON')).toBeUndefined()
})
it('keeps an exported snapshot read-only even when the input claims a grant', async () => {
  act(() => root.render(<ExecutionReportPanel plan={plan} receipt={receipt} />))
  save.mockRejectedValue(new Error('private-path'))
  await act(async () => btn('JSON')!.click())
  expect(parent.textContent).not.toContain('private-path')
  expect(parent.querySelector('[data-harness-action]')).toBeNull()
})
it('prioritizes the reviewer decision over worker success', async () => {
  const source = JSON.stringify({
    ...plan.manifest,
    repair: { maxRounds: 1, spec: 'fix', retest: 'test' }
  })
  const repaired = await desktopPlan(source)
  const data = JSON.parse(receipt)
  data.result.digest = repaired.digest
  data.result.status = 'paused'
  data.result.reviews = [
    { verdict: 'repair', taskId: 'task_2', dispatchId: 'ctx_2', messageId: 'msg_example' }
  ]
  act(() => root.render(<ExecutionReportPanel plan={repaired} receipt={JSON.stringify(data)} />))
  expect(parent.querySelector('li:last-child')?.textContent).toContain('Repair requested')
  expect(parent.textContent).toContain('Paused')
})

function enter(field: string, value: string) {
  const input = parent.querySelector<HTMLInputElement>(`input[name="${field}"]`)!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
it('keeps a manual failure separate from completed workers, and scoped to one test dispatch', async () => {
  act(() => root.render(<ExecutionReportPanel plan={plan} receipt={receipt} />))
  expect(parent.textContent).toContain('Tests unverified')
  expect(btn('Save test record')?.disabled).toBe(true)
  enter('candidate', 'a'.repeat(40))
  enter('command', 'pnpm test')
  enter('criteria', 'AC3')
  enter('evidence', 'test-log.txt')
  enter('conclusion', 'Empty state fails')
  enter('exitCode', '0.5')
  expect(btn('Save test record')?.disabled).toBe(true)
  enter('exitCode', '1')
  expect(parent.textContent).toContain('Command failed')
  save.mockResolvedValue({ canceled: true })
  await act(async () => btn('Save test record')!.click())
  expect(JSON.parse(save.mock.calls[0][0].content)).toMatchObject({
    source: 'manual',
    run: 'run_a',
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    exitCode: 1,
    candidate: 'a'.repeat(40),
    command: 'pnpm test',
    criteria: 'AC3',
    evidence: 'test-log.txt',
    conclusion: 'Empty state fails'
  })
  await act(async () => btn('Save report JSON')!.click())
  expect(save.mock.calls[1][0].content).not.toContain('test-log.txt')
  expect(JSON.parse(save.mock.calls[1][0].content)).toMatchObject({
    testOutcome: 'not_evaluated',
    acceptance: 'not_evaluated'
  })
  enter('exitCode', '0')
  expect(parent.textContent).toContain('Check test output')
  for (const next of [receipt.replace('run_a', 'run_b'), receipt.replace('ctx_1', 'ctx_new')]) {
    enter('command', 'prior')
    act(() => root.render(<ExecutionReportPanel plan={plan} receipt={next} />))
    expect(parent.querySelector<HTMLInputElement>('input[name="command"]')?.value).toBe('')
  }
})
