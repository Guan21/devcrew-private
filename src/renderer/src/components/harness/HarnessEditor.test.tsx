// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HarnessEditor, initialDraft, draftSource, type Draft } from './HarnessEditor'

let container: HTMLDivElement
let root: Root
const change = vi.fn<(patch: Partial<Draft>) => void>()
const load = vi.fn()
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.resetAllMocks()
})
function render(patch: Partial<Draft> = {}) {
  const draft = { ...initialDraft, ...patch }
  act(() => root.render(<HarnessEditor draft={draft} change={change} load={load} />))
  return draft
}
function trigger() {
  return [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === 'Start from an example'
  )
}
it.each([
  ['Feature with tests', 'filter', 'no matches'],
  ['Fix a regression', 'pagination', 'failing test'],
  ['Refactor safely', 'extract', 'before and after']
])('fills editable copy only on choosing %s', async (label, goal, acceptance) => {
  const draft = render({
    reviewer: 'claude',
    starts: '2',
    minutes: '5',
    estimate: '60',
    codex: '30',
    claude: '45'
  })
  const menu = trigger()
  expect(menu).toBeDefined()
  await act(async () => {
    menu!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    )
  })
  expect(change).not.toHaveBeenCalled()
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
  expect(items).toHaveLength(3)
  await act(async () => items.find((item) => item.textContent?.trim() === label)!.click())
  expect(change).toHaveBeenCalledExactlyOnceWith({
    goal: expect.any(String),
    acceptance: expect.any(String),
    constraints: expect.any(String)
  })
  const patch = change.mock.calls[0][0]
  expect(patch.goal?.toLowerCase()).toContain(goal)
  expect(patch.acceptance?.toLowerCase()).toContain(acceptance)
  expect(patch.constraints).toMatch(/\S/)
  expect(load).not.toHaveBeenCalled()
  const next = render({ ...draft, ...patch })
  expect(trigger()).toBeUndefined()
  for (const key of ['goal', 'acceptance', 'constraints'] as const) {
    const input = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      `#harness-${key}`
    )!
    expect(input.value).toBe(patch[key])
    expect(input.readOnly).toBe(false)
  }
  const plan = JSON.parse(draftSource(next))
  expect(plan.tasks.map((t: { agent: string }) => t.agent)).toEqual(['codex', 'codex', 'claude'])
  expect(plan.limits).toMatchObject({
    maxStarts: 2,
    maxMinutes: 5,
    estimate: { maxUsdCents: 60, usdCentsPerStart: { codex: 30, claude: 45 } }
  })
  expect(plan.repair).toBeUndefined()
})
it('never offers a starter over user inputs or on the import tab', () => {
  for (const field of ['goal', 'acceptance', 'constraints', 'source', 'importedName']) {
    render({ [field]: 'draft' })
    expect(trigger()).toBeUndefined()
  }
  render({ mode: 'import' })
  expect(trigger()).toBeUndefined()
  expect(change).not.toHaveBeenCalled()
})
