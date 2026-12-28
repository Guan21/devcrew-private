// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import HarnessStudio from './HarnessStudio'
import { newRehearsal, restoreRehearsal, reviewDraft } from './studio-rehearsal'

vi.mock('../../store', () => ({ useAppStore: () => vi.fn() }))

let root: Root
let container: HTMLDivElement
const save = vi.fn()

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('api', { fs: { saveDownloadedFile: save } })
  save.mockResolvedValue({ canceled: false })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root.render(<HarnessStudio />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})
function button(text: string) {
  const item = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))
  if (!item) {
    throw new Error(text)
  }
  return item
}
async function click(text: string) {
  await act(async () => {
    button(text).click()
  })
}
function fill(id: string, value: string) {
  const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement
  const proto =
    el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('locates AC3, invalidates a stale review and rechecks the saved draft without carrying it to another PBI', async () => {
  await click('Order filters')
  await click('Confirm input')
  await click('AC3 缺少测试计划')
  expect(document.activeElement?.id).toBe('plan-AC3')
  fill('plan-AC3', 'Clear stale orders on zero matches')
  expect(button('Export plan').disabled).toBe(true)
  await click('Review again')
  expect(container.textContent).not.toContain('AC3 缺少测试计划')
  expect(container.textContent).toContain('No blocking issues')
  await click('Local rehearsal')
  expect(container.textContent).toContain('test-report.md')
  expect(save).not.toHaveBeenCalled()
  await click('Export plan')
  const data = JSON.parse(save.mock.calls[0][0].content)
  expect(data.changes).toEqual([
    {
      label: 'AC3',
      before: 'develop → test',
      after: 'develop → test → Clear stale orders on zero matches'
    }
  ])
  expect(data.workersStarted).toBe(0)
  const restored = restoreRehearsal(JSON.stringify({ ...data, designApproved: true, issues: [] }))
  expect(reviewDraft(restored).issues.map((i) => i.code)).toContain('design-approval')
  expect(restored.coverage?.[2].plan).toBe('Clear stale orders on zero matches')
  await click('My workflows')
  await click('Your PBI')
  fill('studio-pbi', 'Feature: Invoices\nAC7: List active invoices')
  await click('Confirm input')
  expect(container.textContent).toContain('AC7 缺少测试计划')
  expect(container.textContent).not.toContain('Clear stale orders')
  expect(container.querySelector('#plan-AC3')).toBeNull()
})

it('requires a fresh mapping after changing even one line in the same input', async () => {
  await click('Your PBI')
  fill('studio-pbi', 'Feature: Inventory\nAC1: Show totals')
  await click('Confirm input')
  fill('plan-AC1', 'Check totals')
  await click('Review again')
  await click('Review input')
  fill('studio-pbi', 'Feature: Inventory\nAC1: Hide totals')
  await click('Confirm input')
  expect(container.querySelector<HTMLInputElement>('#plan-AC1')?.value).toBe('')
  expect(container.textContent).not.toContain('Check totals')
})

it('rejects altered built-in data, mismatched mappings and unsupported schemas', () => {
  const snapshot = reviewDraft(newRehearsal('demo'))
  for (const patch of [
    { input: 'custom' },
    { coverage: [] },
    { ruleVersion: 2 },
    { draft: { version: 42 } }
  ]) {
    expect(() => restoreRehearsal(JSON.stringify({ ...snapshot, ...patch }))).toThrow()
  }
})

it('saves only reviewed steps and requires an explicit fresh PBI for the saved template', async () => {
  await click('Order filters')
  await click('Confirm input')
  fill('plan-AC3', 'Private test description')
  await click('Review again')
  const digest = vi.spyOn(crypto.subtle, 'digest')
  async function waitForDigest(text: string) {
    await act(async () => {
      button(text).click()
      await digest.mock.results.at(-1)?.value
    })
  }
  try {
    await waitForDigest('Save steps without')
    const name = container.querySelector<HTMLInputElement>('details input[type="text"]')!
    fill(name.id, 'Reusable seven steps')
    const consent = container.querySelector<HTMLButtonElement>('details [role=checkbox]')!
    act(() => consent.click())
    await waitForDigest('Save template')
    const key = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).find(
      (k) => k?.startsWith('devcrew.harness-template.v1.')
    )!
    const record = localStorage.getItem(key)!
    expect(record).not.toContain('Private test description')
    expect(record).not.toContain('PBI-042')
    await click('My workflows')
    expect(container.textContent).toContain('Reusable seven steps')
    await waitForDigest('Load')
    expect(container.textContent).toContain('尚未评估覆盖')
    await click('Use with a new PBI')
    expect(container.querySelector<HTMLTextAreaElement>('#studio-pbi')?.value).toBe('')
    localStorage.removeItem(key)
  } finally {
    digest.mockRestore()
  }
})

it('offers only read-only preflight commands for a saved, current and complete review', async () => {
  save.mockResolvedValue({ canceled: false, destinationPath: 'C:\\private\\orders.json' })
  await click('Order filters')
  await click('Confirm input')
  await click('Export plan')
  expect(container.textContent).not.toContain('Check the execution target')
  fill('plan-AC3', 'Check the empty state')
  await click('Review again')
  await click('Export plan')
  const section = [...container.querySelectorAll('details')].find((el) =>
    el.textContent?.includes('Check the execution target')
  )!
  const [run, worktree, model, prior] = section.querySelectorAll('input')
  function update(input: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  update(run, 'run_sample')
  update(worktree, 'identity:wt2:local:two')
  for (const invalid of ['default', 'unsafe & echo', "bad'value", '--approve']) {
    update(model, invalid)
    expect(section.textContent).not.toContain('harness preflight')
  }
  update(model, 'explicit-model')
  expect(section.textContent).toContain(
    'harness preflight --file orders.json --run run_sample --worktree identity:wt2:local:two --codex-model explicit-model --json'
  )
  expect(section.textContent).not.toContain('private')
  update(prior, 'short')
  expect(section.textContent).not.toContain('harness preflight')
  update(prior, 'b'.repeat(64))
  expect(section.textContent).toContain('--expected-digest')
  fill('plan-AC3', 'New plan')
  expect(container.textContent).not.toContain('harness preflight')
})
