import { writeFile } from 'node:fs/promises'
import { test, expect } from './helpers/orca-app'
import { waitForSessionReady } from './helpers/store'

test.use({ orcaAppExtraEnv: { ORCA_BACKGROUND_LAUNCH: '1' } })

test('Harness Studio reviews a missing test and keeps the next PBI independent', async ({
  orcaPage: page,
  electronApp
}, testInfo) => {
  await waitForSessionReady(page)
  await page.evaluate(() => window.__store!.getState().updateSettings({ uiLanguage: 'zh' }))
  page.setDefaultTimeout(12000)
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((w) => !w.isVisible())
    )
  ).toBe(true)
  const cdp = await page.context().newCDPSession(page)
  async function capture(name: string) {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(testInfo.outputPath(`${name}.png`), Buffer.from(data, 'base64'))
  }
  await capture('sidebar')
  await expect(page.locator('[data-harness-studio-entry]')).toBeVisible()
  await page.locator('[data-harness-studio-entry]').click()
  await expect(page.getByRole('heading', { name: 'Harness Studio' })).toBeVisible()
  await capture('my-workflows')
  await page.getByRole('button', { name: /订单筛选 · 演示版/ }).click()
  await page.getByRole('button', { name: /确认输入并审查/ }).click()
  const missing = page.getByRole('button', { name: /AC3 缺少测试计划/ })
  await expect(missing).toBeVisible()
  await capture('review')
  await missing.click()
  await expect(page.locator('#plan-AC3')).toBeFocused()
  await page.locator('#plan-AC3').fill('无匹配时清空旧列表并显示空态')
  await expect(page.getByRole('button', { name: /导出计划和问题清单/ })).toBeDisabled()
  await page.getByRole('button', { name: '重新审查' }).last().click()
  await expect(missing).toHaveCount(0)
  await page.getByRole('button', { name: '本地预演' }).click()
  await expect(page.getByText(/计划读取/)).toBeVisible()
  await capture('rehearsal')
  await page.getByRole('button', { name: '我的流程' }).click()
  await page.getByRole('button', { name: /七阶段开发流程 · 通用版/ }).click()
  const nextPbi = 'Feature: Search\nAC9: Find a contact'
  await page.locator('main input[type=file][accept*=".md"]').setInputFiles({
    name: 'PBI.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from(nextPbi)
  })
  await expect(page.locator('#studio-pbi')).toHaveValue(nextPbi)
  await page.getByRole('button', { name: /确认输入并审查/ }).click()
  await expect(page.locator('#plan-AC9')).toHaveValue('')
  await expect(page.locator('#plan-AC3')).toHaveCount(0)
  await cdp.detach()
})
