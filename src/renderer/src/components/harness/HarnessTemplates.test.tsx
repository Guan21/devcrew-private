// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildHarness } from '../../../../shared/harness/builder'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { HarnessTemplates } from './HarnessTemplates'

let container: HTMLDivElement
let root: Root
let plan: DesktopPlan
const load = vi.fn()
beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    get length() {
      return store.size
    },
    key: (index: number) => [...store.keys()][index] ?? null,
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  plan = await desktopPlan(
    JSON.stringify(
      buildHarness({ goal: 'Export reports', acceptance: 'Test empty rows', agent: 'codex' })
    )
  )
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  load.mockReset()
})
function render(current?: DesktopPlan) {
  act(() =>
    root.render(<HarnessTemplates key={current ? 'save' : 'load'} onLoad={load} plan={current} />)
  )
  act(() => container.querySelector('summary')!.click())
}
function button(text: string) {
  const node = [...container.querySelectorAll('button')].find((n) => n.textContent === text)
  if (!node) {
    throw new Error(`Missing button ${text}`)
  }
  return node
}
function enterName(name: string) {
  const input = container.querySelector('input[type=text]')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function click(text: string) {
  const digest = vi.spyOn(crypto.subtle, 'digest')
  await act(async () => {
    button(text).click()
    await digest.mock.results.at(-1)?.value
  })
  digest.mockRestore()
}
function consent() {
  act(() => container.querySelector<HTMLElement>('[role=checkbox]')!.click())
}
async function save() {
  render(plan)
  enterName('Export')
  consent()
  await click('Save template')
  await vi.waitFor(() => expect(localStorage.length).toBe(1))
}

it('only stores reviewed plans after plaintext opt-in, then loads canonical source on demand', async () => {
  render(plan)
  enterName('Export')
  expect(container.textContent).toContain('plain text')
  expect(button('Save template').disabled).toBe(true)
  expect(localStorage.length).toBe(0)
  consent()
  await click('Save template')
  await vi.waitFor(() => expect(localStorage.length).toBe(1))
  render()
  expect(load).not.toHaveBeenCalled()
  await click('Load')
  await vi.waitFor(() => expect(load).toHaveBeenCalledWith(plan.content))
})
it('shows existing templates in Studio and refreshes when a new one is saved', async () => {
  const original = JSON.stringify({ name: 'Original', content: plan.content, digest: plan.digest })
  localStorage.setItem('devcrew.harness-template.v1.original', original)
  act(() =>
    root.render(
      <>
        <HarnessTemplates readOnly onLoad={load} />
        <HarnessTemplates plan={plan} onLoad={load} />
      </>
    )
  )
  expect(container.querySelector('details')?.open).toBe(true)
  expect(container.textContent).toContain('Original')
  expect(container.textContent).not.toContain('Delete')
  enterName('Second')
  consent()
  await click('Save template')
  await vi.waitFor(() => expect(container.textContent).toContain('Second'))
  expect(localStorage.getItem('devcrew.harness-template.v1.original')).toBe(original)
  expect(container.textContent).not.toContain('Delete')
  await click('Load')
  expect(load).toHaveBeenCalledWith(plan.content)
})
it('rejects duplicate and invalid names without overwriting a saved plan', async () => {
  await save()
  const original = localStorage.getItem(localStorage.key(0)!)
  render()
  render(plan)
  enterName('    ')
  expect(button('Save template').disabled).toBe(true)
  enterName('  EXPORT  ')
  consent()
  await click('Save template')
  await vi.waitFor(() =>
    expect(container.querySelector('[role=alert]')?.textContent).toContain('already')
  )
  expect(localStorage.getItem(localStorage.key(0)!)).toBe(original)
  expect(localStorage.length).toBe(1)
})
it('revalidates stored instructions and rejects changed content before loading', async () => {
  await save()
  const key = localStorage.key(0)!
  localStorage.setItem(
    key,
    localStorage.getItem(key)!.replaceAll('Export reports', 'Modified version')
  )
  render()
  await click('Load')
  await vi.waitFor(() => expect(container.querySelector('[role=alert]')).not.toBeNull())
  expect(load).not.toHaveBeenCalled()
})
it('only deletes the selected record after a second explicit action', async () => {
  await save()
  localStorage.setItem('unrelated', 'keep')
  render()
  await click('Delete')
  await click('Cancel')
  expect(localStorage.length).toBe(2)
  await click('Delete')
  await click('Confirm delete')
  expect(localStorage.length).toBe(1)
  expect(localStorage.getItem('unrelated')).toBe('keep')
})
it('does not delete a record that changed after selection', async () => {
  await save()
  const key = localStorage.key(0)!
  render()
  await click('Delete')
  localStorage.setItem(key, 'corrupt')
  await click('Confirm delete')
  expect(localStorage.getItem(key)).toBe('corrupt')
  expect(container.querySelector('[role=alert]')).not.toBeNull()
})
it('handles unavailable browser storage and does not expose content in the error', async () => {
  render(plan)
  enterName('Export')
  consent()
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
    throw new Error('private-write-error-marker')
  })
  await click('Save template')
  await vi.waitFor(() => expect(container.querySelector('[role=alert]')).not.toBeNull())
  expect(container.textContent).not.toContain('private-write-error-marker')
  expect(localStorage.length).toBe(0)
})
