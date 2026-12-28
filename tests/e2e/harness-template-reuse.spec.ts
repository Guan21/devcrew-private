import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { test, expect } from './helpers/orca-app'
import { waitForSessionReady } from './helpers/store'

test.use({ orcaAppExtraEnv: { ORCA_BACKGROUND_LAUNCH: '1' } })

function syntheticLegacyTemplate(name: string) {
  const content = JSON.stringify({
    version: 1,
    name,
    goal: 'Synthetic local rehearsal',
    tasks: [
      { id: 'build', role: 'implement', agent: 'codex', spec: name, dependsOn: [] },
      { id: 'check', role: 'review', agent: 'codex', spec: 'Inspect', dependsOn: ['build'] }
    ]
  })
  return JSON.stringify({
    name,
    content,
    digest: createHash('sha256').update(content).digest('hex')
  })
}

test('reuses reviewed steps without carrying over a synthetic PBI or an approval', async ({
  orcaPage: page,
  electronApp
}, testInfo) => {
  test.setTimeout(240_000)
  page.setDefaultTimeout(15_000)
  await waitForSessionReady(page)
  const hidden = () =>
    electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((w) => !w.isVisible())
    )
  expect(await hidden()).toBe(true)
  await page.evaluate(() => window.__store!.getState().updateSettings({ uiLanguage: 'en' }))
  const cdp = await page.context().newCDPSession(page)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const workflows = button('My workflows')
  const generic = page.getByRole('button', { name: /Seven stages · Your PBI/ })
  const input = page.locator('#studio-pbi')
  const instructions = page.getByRole('textbox', { name: 'Step instructions' })
  const waiting = page.getByRole('button', { name: /Waiting.*develop/ })
  const design = page.locator('main button[aria-pressed]').filter({ hasText: 'design' })
  const templates = page.locator('main details')
  const load = (name: string) =>
    templates.getByText(name, { exact: true }).locator('..').getByRole('button', { name: 'Load' })

  await page.locator('[data-harness-studio-entry]').click()
  await expect(templates.getByText('Save a reviewed workflow to reuse it here.')).toBeVisible()
  await generic.click()
  await input.fill('Feature: Synthetic tickets\nAC7: Display archived tickets')
  await button('Confirm input and review').click()
  await expect(waiting).toBeVisible()
  await design.click()
  const original = await instructions.inputValue()
  await instructions.fill('Temporary edit')
  await button('Undo edit').click()
  await expect(instructions).toHaveValue(original)
  await instructions.fill('Synthetic design checklist')
  await page.locator('#plan-AC7').fill('Check archived rows')
  await button('Review again').last().click()
  const before = await design.evaluate((el) => el.style.left)
  await design.press('ArrowRight')
  const moved = await design.evaluate((el) => el.style.left)
  expect(moved).not.toBe(before)
  await button('Zoom in').click()
  await button('Save steps without PBI or test plans').click()
  await page.getByLabel('Template name').fill('Synthetic reusable')
  await expect(button('Save template')).toBeDisabled()
  await templates.getByRole('checkbox').click()
  await button('Save template').click()
  await expect(page.getByLabel('Template name')).toHaveValue('')

  const prefix = 'devcrew.harness-template.v1.'
  const saved = await page.evaluate(
    (prefix) =>
      Object.keys(localStorage)
        .filter((key) => key.startsWith(prefix))
        .map((key) => localStorage.getItem(key)),
    prefix
  )
  expect(saved).toHaveLength(1)
  expect(saved[0]).toContain('Synthetic design checklist')
  expect(saved[0]).not.toMatch(
    /Synthetic tickets|archived tickets|Check archived rows|AC7|designApproved/
  )
  const legacy = ['Synthetic legacy A', 'Synthetic legacy B']
  const fixtures = legacy.map(syntheticLegacyTemplate)
  await page.evaluate(
    ({ prefix, fixtures }) =>
      fixtures.forEach((record, index) => localStorage.setItem(prefix + index, record)),
    { prefix, fixtures }
  )
  await workflows.click()
  await expect(templates.getByRole('button', { name: 'Load' })).toHaveCount(3)
  await expect(templates.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(testInfo.outputPath('synthetic-templates.png'), Buffer.from(data, 'base64'))
  for (const name of legacy) {
    await load(name).click()
    await expect(instructions).toHaveValue(name)
    await expect(page.getByText(/尚未评估覆盖|coverage.*not.*assessed/i)).toBeVisible()
    await workflows.click()
  }
  expect(
    await page.evaluate((prefix) => [0, 1].map((i) => localStorage.getItem(prefix + i)), prefix)
  ).toEqual(fixtures)

  await load('Synthetic reusable').click()
  await button('Use with a new PBI').click()
  await expect(input).toHaveValue('')
  await input.fill('Feature: Synthetic contacts\nAC9: Find a contact')
  await button('Confirm input and review').click()
  await expect(waiting).toBeVisible()
  await expect(page.locator('#plan-AC7')).toHaveCount(0)
  await expect(page.locator('#plan-AC9')).toHaveValue('')
  await design.click()
  await expect(instructions).toHaveValue('Synthetic design checklist')

  await workflows.click()
  await generic.click()
  await input.fill('Feature: Synthetic layout\nAC1: Restore layout')
  await button('Confirm input and review').click()
  await expect(design).toHaveCSS('left', moved)
  await expect(page.locator('main').getByText('125%', { exact: true })).toBeVisible()
  expect(await hidden()).toBe(true)
  await cdp.detach()
})
