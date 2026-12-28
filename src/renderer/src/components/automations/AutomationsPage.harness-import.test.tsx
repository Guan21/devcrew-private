// @vitest-environment happy-dom

import { act } from 'react'
import { expect, it, vi } from 'vitest'
import { buildHarness } from '../../../../shared/harness/builder'
import {
  api,
  installAutomationsPageHarness,
  mocks,
  refreshOnFocus,
  renderPage,
  scopedList
} from './automations-page-test-harness'
import * as panel from './AutomationsListPanel'

installAutomationsPageHarness()

it.each([true, false])(
  'keeps the import draft across focus refresh (empty = %s)',
  async (empty) => {
    const actual = await vi.importActual<typeof panel>('./AutomationsListPanel')
    vi.spyOn(panel, 'AutomationsListPanel').mockImplementation(actual.AutomationsListPanel)
    if (empty) {
      api.automations.list.mockResolvedValue([])
      scopedList([])
    }
    mocks.state.openHarnessPage = vi.fn()
    const { container } = await renderPage()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-harness-launcher]')!.click()
    })
    await act(async () => {
      await vi.dynamicImportSettled()
    })
    const action = (text: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role=dialog] button')].find(
        (el) => el.textContent?.trim() === text
      )!
    expect(action('Open Harness Studio')).toBeDefined()
    const tab = [...document.querySelectorAll('[role=tab]')].find(
      (el) => el.textContent === 'Import'
    )!
    await act(async () => {
      tab.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    })
    const input = document.querySelector<HTMLInputElement>('#harness-file')!
    const source = JSON.stringify(
      buildHarness({ goal: 'Totals', acceptance: 'Check zero', agent: 'codex' })
    )
    async function choose(file?: File) {
      Object.defineProperty(input, 'files', { value: file ? [file] : [], configurable: true })
      await act(async () => {
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    await choose(new File([source], 'totals.json'))
    const draft = () => document.querySelector<HTMLTextAreaElement>('#harness-source')?.value
    expect(draft()).toBe(source)
    const refresh = Promise.withResolvers<[]>()
    api.automations.list.mockReturnValueOnce(refresh.promise)
    await refreshOnFocus()
    expect(api.automations.list).toHaveBeenCalledTimes(2)
    expect(draft()).toBe(source)
    await act(async () => refresh.resolve([]))
    await choose()
    expect(draft()).toBe(source)
    await choose(new File(['{'], 'bad.json'))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('Cannot import')
    expect(draft()).toBe(source)
    await choose(new File(['# Order filters\nAC1 list orders'], 'PBI.md'))
    expect(document.querySelector('[role=alert]')?.textContent).toContain('PBI input')
    expect(draft()).toBe(source)

    const saveDownloadedFile = vi
      .fn()
      .mockResolvedValue({ canceled: false, destinationPath: 'totals.json' })
    vi.stubGlobal('api', { ...api, fs: { saveDownloadedFile } })
    try {
      await act(async () => action('Preview workflow').click())
      await vi.waitFor(async () => {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 0))
        })
        expect(action('Save JSON')).toBeDefined()
      })
      await act(async () => action('Save JSON').click())
      expect(JSON.parse(saveDownloadedFile.mock.calls[0][0].content)).toEqual(JSON.parse(source))
      await act(async () => action('Close').click())
      expect(document.querySelector('[role=dialog]')).toBeNull()
      await act(async () =>
        container.querySelector<HTMLButtonElement>('[data-harness-launcher]')!.click()
      )
      expect(document.querySelector('#harness-run')).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  }
)
