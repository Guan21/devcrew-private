import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import * as acceptance from '../acceptance-ui.mjs'

let browser
before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.ACCEPTANCE_TEST_BROWSER_CHANNEL
      ? { channel: process.env.ACCEPTANCE_TEST_BROWSER_CHANNEL }
      : {})
  })
})
after(async () => {
  await browser?.close()
})

const restoredMap = '<section aria-label="Session native execution">Restored task history</section>'
const promoTitle = 'Let agents drive DevCrew with the DevCrew CLI'

test('reopened map dismisses only the CLI promotion through its Close control', async () => {
  const page = await browser.newPage()
  try {
    await page.setContent(`<main aria-hidden="true">${restoredMap}</main>
      <div role="dialog" aria-label="${promoTitle}">
        <button onclick="window.installed = true">Install CLI &amp; Skills</button>
        <button onclick="document.querySelector('main').removeAttribute('aria-hidden'); this.parentElement.remove()">Close</button>
      </div>`)
    await assert.rejects(
      page.getByRole('button', { name: 'Project Map', exact: true }).click({ timeout: 100 }),
      /Timeout/
    )
    assert.equal(typeof acceptance.openProjectMap, 'function')
    await acceptance.openProjectMap(page, { timeoutMs: 1000 })
    await expect(page.getByRole('region', { name: 'Session native execution' })).toBeVisible()
    assert.equal(await page.evaluate(() => window.installed), undefined)
  } finally {
    await page.close()
  }
})

test('initial map navigation waits for and uses its normal launcher', async () => {
  const page = await browser.newPage()
  try {
    await page.setContent(
      `<button onclick="document.querySelector('main').innerHTML = '${restoredMap.replaceAll('"', '&quot;')}'">Project Map</button><main></main>`
    )
    assert.equal(typeof acceptance.openProjectMap, 'function')
    await acceptance.openProjectMap(page, { timeoutMs: 1000 })
    await expect(page.getByRole('region', { name: 'Session native execution' })).toBeVisible()
  } finally {
    await page.close()
  }
})

test('an unrelated authorization dialog remains a refusal boundary', async () => {
  const page = await browser.newPage()
  try {
    await page.setContent(`<main aria-hidden="true">${restoredMap}</main>
      <div role="dialog" aria-label="Authorize local Project scope">
        <button onclick="window.authorized = true">Authorize once</button><button>Close</button>
      </div>`)
    assert.equal(typeof acceptance.openProjectMap, 'function')
    await assert.rejects(acceptance.openProjectMap(page, { timeoutMs: 150 }))
    await expect(page.getByRole('dialog', { name: 'Authorize local Project scope' })).toBeVisible()
    assert.equal(await page.evaluate(() => window.authorized), undefined)
  } finally {
    await page.close()
  }
})
