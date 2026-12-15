// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { Dialog } from '@/components/ui/dialog'
import HarnessDialog from './HarnessDialog'

let root: Root
const save = vi.fn()
const copy = vi.fn()
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('api', { fs: { saveDownloadedFile: save }, ui: { writeClipboardText: copy } })
  root = createRoot(document.createElement('div'))
  act(() =>
    root.render(
      <Dialog open>
        <HarnessDialog />
      </Dialog>
    )
  )
})
afterEach(() => {
  act(() => root.unmount())
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
function button(name: string) {
  const el = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)
  if (!el) {
    throw new Error(name)
  }
  return el
}
function fill(id: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`#harness-${id}`)!
  act(() => {
    const prototype =
      el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function click(name: string) {
  await act(async () => {
    button(name).click()
  })
  if (name === 'Preview workflow') {
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(document.querySelector('[data-manifest-digest]')).not.toBeNull()
    })
  }
}
it('previews locally and keeps the draft on cancel or edit', async () => {
  fill('goal', 'Build totals')
  fill('acceptance', 'Check zero')
  await click('Preview workflow')
  expect(document.body.textContent).toContain('Build totals')
  expect(save).not.toHaveBeenCalled()
  save.mockResolvedValueOnce({ canceled: true })
  await click('Save JSON')
  expect(JSON.parse(save.mock.calls[0][0].content).tasks).toHaveLength(3)
  expect(document.querySelector('#harness-run')).toBeNull()
  await click('Edit')
  expect(document.querySelector<HTMLTextAreaElement>('#harness-goal')?.value).toBe('Build totals')
  expect(copy).not.toHaveBeenCalled()
})
it('requires a matching receipt and resets confirmation after target edits', async () => {
  fill('goal', 'Check totals')
  fill('acceptance', 'Check empty files')
  await click('Preview workflow')
  save.mockResolvedValueOnce({ canceled: false, destinationPath: 'E:\\drafts\\workflow.json' })
  await click('Save JSON')
  fill(
    'run',
    JSON.stringify({
      ok: true,
      result: {
        run: { id: 'run_one', legacy: 0, consumer_generation: 1, objective: 'private text' }
      }
    })
  )
  expect(document.querySelector<HTMLInputElement>('#harness-run')?.value).toBe('run_one')
  fill('worktree', 'identity:wt2:local:sample')
  const digest = document
    .querySelector('[data-manifest-digest]')!
    .getAttribute('data-manifest-digest')
  fill(
    'receipt',
    JSON.stringify({
      ok: true,
      result: {
        run: 'run_one',
        worktree: 'identity:wt2:local:sample',
        digest,
        maxParallel: 1,
        effect: 'preview',
        workersStarted: 0,
        executionDigest: 'a'.repeat(64),
        checkpoint: '/qa/devcrew-run_one'
      }
    })
  )
  expect(button('Copy start command').disabled).toBe(true)
  act(() => document.querySelector<HTMLButtonElement>('#harness-confirm')!.click())
  await click('Copy start command')
  expect(copy).toHaveBeenCalledWith(
    expect.stringContaining('orca harness supervise --file workflow.json')
  )
  fill('run', 'run_two')
  expect(document.body.textContent).not.toContain('Copy start command')
  expect(copy).toHaveBeenCalledTimes(1)
})
