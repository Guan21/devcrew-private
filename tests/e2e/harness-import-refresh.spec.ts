import { writeFile } from 'node:fs/promises'
import { buildHarness } from '../../src/shared/harness/builder'
import { AUTOMATIONS_CHANGED_EVENT } from '../../src/renderer/src/lib/automations-changed-window-event'
import { test, expect } from './helpers/orca-app'

test.use({ orcaAppExtraEnv: { ORCA_BACKGROUND_LAUNCH: '1' } })

test('ten imports retain their own draft across an empty Automations list refresh', async ({
  orcaPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(300_000)
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((w) => !w.isVisible())
    )
  ).toBe(true)
  await page.evaluate(() =>
    window.__store!.getState().updateSettings({ uiLanguage: 'en', showAutomationsButton: true })
  )
  await page.getByRole('button', { name: 'Automations', exact: true }).click()
  const entry = page.locator('[data-harness-launcher]')
  const dialog = page.getByRole('dialog')
  const cdp = await page.context().newCDPSession(page)
  let previous = ''
  for (let cycle = 1; cycle <= 10; cycle++) {
    await entry.click()
    if (cycle === 1) {
      await dialog.getByRole('tab', { name: 'Import', exact: true }).click()
    } else {
      await dialog.getByRole('button', { name: 'Edit', exact: true }).click()
      await expect(dialog.locator('#harness-source')).toHaveValue(previous)
    }
    const source = JSON.stringify(
      buildHarness({
        goal: `Verify order filters ${cycle}`,
        acceptance: 'Clear old rows when no matches remain.',
        agent: 'codex'
      })
    )
    await dialog.locator('#harness-file').setInputFiles({
      name: 'orders.json',
      mimeType: 'application/json',
      buffer: Buffer.from(source)
    })
    const draft = dialog.locator('#harness-source')
    await expect(draft).toHaveValue(source)
    // The empty-list skeleton removes the toolbar. Prove the refresh actually remounted it.
    const oldEntry = await entry.elementHandle()
    if (!oldEntry) {
      throw new Error('Missing toolbar before the automation refresh')
    }
    await page.evaluate(
      (event) => window.dispatchEvent(new CustomEvent(event, { detail: {} })),
      AUTOMATIONS_CHANGED_EVENT
    )
    await expect.poll(() => oldEntry.evaluate((node) => node.isConnected)).toBe(false)
    await oldEntry.dispose()
    await entry.waitFor({ state: 'attached' })
    await expect(draft).toHaveValue(source)
    await dialog.getByRole('button', { name: 'Preview workflow' }).click()
    await expect(dialog.locator('[data-manifest-digest]')).toHaveAttribute(
      'data-manifest-digest',
      /^[a-f0-9]{64}$/
    )
    if (cycle === 10) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(testInfo.outputPath('retained-import.png'), Buffer.from(data, 'base64'))
    }
    previous = source
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  await cdp.detach()
})
