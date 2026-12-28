// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HarnessManifest } from '../../../../../shared/harness/manifest'
import SessionDraft from './SessionDraft'

let container: HTMLDivElement
let root: Root
const onDraft = vi.fn<(manifest: HarnessManifest) => void>()

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<SessionDraft onDraft={onDraft} />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  onDraft.mockReset()
})

function button(label: string) {
  return [...container.querySelectorAll('button')].find((b) => b.textContent === label)!
}

function extract(text: string) {
  container.querySelector('textarea')!.value = text
  act(() => button('Extract locally').click())
}

it('requires explicit selection and confirmation, drops the raw text and sends only checked changes', () => {
  extract('EACCES /Users/EXAMPLE_STAFF\nTests failed')
  expect(container.querySelector('textarea')).toBeNull()
  expect(container.textContent).not.toContain('EXAMPLE_STAFF')
  expect(container.textContent).toContain('AI review has not run')
  expect(button('Confirm and edit draft').disabled).toBe(true)
  const boxes = container.querySelectorAll<HTMLButtonElement>('[role=checkbox]')
  expect(boxes).toHaveLength(2)
  act(() => boxes[0].click())
  expect(onDraft).not.toHaveBeenCalled()
  act(() => button('Confirm and edit draft').click())
  expect(onDraft).toHaveBeenCalledTimes(1)
  const manifest = onDraft.mock.calls[0][0]
  expect(manifest.tasks[0].spec).toContain('Line 1')
  expect(JSON.stringify(manifest)).not.toMatch(/EXAMPLE_STAFF|Line 2/)
  expect(container.querySelector('textarea')!.value).toBe('')
})

it('clears selected changes before a second excerpt', () => {
  extract('tests passed')
  act(() => container.querySelector<HTMLButtonElement>('[role=checkbox]')!.click())
  act(() => button('Clear').click())
  extract('No output')
  expect(button('Confirm and edit draft').disabled).toBe(true)
  expect(container.textContent).not.toContain('Past test result')
  expect(onDraft).not.toHaveBeenCalled()
})

it('rejects empty and oversized excerpts without truncating them', () => {
  for (const text of [' ', '字'.repeat(22000)]) {
    extract(text)
    expect(container.querySelector('[role=alert]')?.textContent).toContain('64 KiB')
    expect(container.querySelector('textarea')!.value).toBe(text)
  }
  expect(onDraft).not.toHaveBeenCalled()
})
