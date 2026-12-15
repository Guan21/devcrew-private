import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { respond } from './harness-dialog.mjs'
import { prepareWorkspace } from './harness-workspace.mjs'
import { runProcess } from './run-process.mjs'
import { digest, content, projectOutcome, publicCode } from './harness-checks.mjs'

const role = (owner, type, name) => owner.getByRole(type, { name, exact: true })
const stageNames = [
  'installedCli',
  'automations',
  'guided',
  'templates',
  'import',
  'cdp',
  'closeEditor',
  'workspace',
  'connect',
  'cancel',
  'start',
  'dispatch',
  'pause',
  'settled',
  'resume',
  'completion',
  'history'
]
export { stageNames }
export function marker(root, name) {
  try {
    return publicCode(readFileSync(join(root, `${name}.txt`), 'utf8').trim())
  } catch {
    return null
  }
}

export async function exercise({
  page,
  expect,
  stage,
  profile,
  clean,
  cli,
  root,
  target,
  native,
  screenshot,
  checkHidden
}) {
  const show = async () => {
    if (!(await page.locator('[data-harness-launcher]').isVisible())) {
      await role(page, 'button', 'Automations').click({ timeout: 30000 })
    }
    await page.locator('[data-harness-launcher]').click({ timeout: 20000 })
    await page.locator('#harness-goal').waitFor()
  }
  const button = (name) => role(page, 'button', name)
  const field = (id) => page.locator(`#harness-${id}`)
  const action = (name) => page.locator(`[data-harness-action="${name}"]`)
  const snapshot = page.locator('[data-manifest-digest]')
  await stage('installedCli', async () => {
    const response = await runProcess(cli, ['harness', 'connect', '--help'], {
      cwd: root,
      env: { ...clean, ORCA_USER_DATA_PATH: profile },
      timeoutMs: 25000
    })
    assert.equal(response.exitCode, 0)
    assert.match(response.stdout, /harness connect/)
    assert.match(response.stdout, /--digest/)
  })
  await stage('automations', show)
  await stage('guided', async () => {
    await field('goal').fill('Count whole blocks')
    await field('acceptance').fill('One minute gives one block.')
    await button('Preview workflow').click()
    await expect(snapshot).toHaveAttribute('data-manifest-digest', /^[a-f0-9]{64}$/)
    await expect(page.getByText('Up to 3 worker starts', { exact: true })).toBeVisible()
  })
  await stage('templates', async () => {
    const section = page
      .locator('details')
      .filter({ has: page.getByText('Save as a personal template', { exact: true }) })
    await section.locator('summary').click()
    await section.getByLabel('Template name').fill('Synthetic verification')
    await expect(button('Save template')).toBeDisabled()
    await role(section, 'checkbox', /Save the entire workflow/).click()
    await button('Save template').click()
    await expect(section.getByLabel('Template name')).toHaveValue('')
    await button('Edit').click()
  })
  await stage('import', async () => {
    await role(page, 'tab', 'Import').click()
    await field('file').setInputFiles({
      name: 'blocks.json',
      mimeType: 'application/json',
      buffer: Buffer.from(content)
    })
    await expect(field('source')).toHaveValue(content)
    await button('Preview workflow').click()
    await expect(snapshot).toHaveAttribute('data-manifest-digest', digest)
    await button('Use imported file').click()
    await field('run').waitFor()
  })
  await stage('cdp', async () => {
    await checkHidden()
    await screenshot()
  })
  // The real workspace launcher can navigate away from Automations.
  await stage('closeEditor', async () => {
    await page.keyboard.press('Escape')
    await expect(field('run')).toHaveCount(0)
  })
  let connection
  await stage(
    'workspace',
    async () => {
      connection = await prepareWorkspace({ page, profile, cli, root, clean, digest, content })
    },
    190000
  )
  const { run, worktree, executionDigest } = connection
  const selected = { run, worktree, digest, maxParallel: 1 }
  const state = () =>
    page.evaluate(
      (target) => window.api.harnessControl.request({ type: 'status', target }),
      selected
    )
  const nativeClick = async (answer) => {
    const current = await state()
    assert.equal(current?.executionDigest, executionDigest)
    assert.equal(current?.phase, answer === 'Resume' ? 'resumable' : 'ready')
    assert.equal(current.maxStarts, 2)
    assert.equal(current.maxMinutes, 5)
    assert.equal(current.maxUsdCents, 45)
    const btn = action(answer === 'Resume' ? 'resume' : 'start')
    await expect(btn).toBeEnabled({ timeout: 15000 })
    const clicked = btn.click().then(
      () => true,
      () => false
    )
    await respond({ native, target, answer, run, worktree, digest, executionDigest })
    assert(await clicked)
  }
  await stage('connect', async () => {
    if (!(await field('run').isVisible())) {
      if (!(await page.locator('[data-harness-launcher]').isVisible())) {
        await role(page, 'button', 'Automations').click({ timeout: 30000 })
      }
      await page.locator('[data-harness-launcher]').click({ timeout: 20000 })
      await page.locator('#harness-run, #harness-goal').first().waitFor()
      if (!(await field('run').isVisible())) {
        await role(page, 'tab', 'Import').click()
        await field('file').setInputFiles(join(root, 'blocks.json'))
        await expect(field('source')).toHaveValue(content)
        await button('Preview workflow').click()
        await button('Use imported file').click()
      }
    }
    await field('run').fill(run)
    await field('worktree').fill(worktree)
    await expect(action('start')).toBeEnabled({ timeout: 25000 })
    await checkHidden()
  })
  await stage('cancel', async () => {
    await nativeClick('Cancel')
    await delay(2500)
    await expect(action('start')).toBeEnabled()
    assert.equal((await state())?.phase, 'ready')
    assert(!existsSync(join(root, `devcrew-${run}`)))
    assert(!existsSync(join(root, 'worker.txt')))
  })
  await stage('start', () => nativeClick('Start'))
  await stage(
    'dispatch',
    async () => {
      await expect.poll(() => marker(root, 'worker'), { timeout: 80000 }).toBe('WAIT_RELEASE')
      await expect(action('pause')).toBeEnabled({ timeout: 12000 })
    },
    100000
  )
  await stage('pause', async () => {
    await action('pause').click()
    await expect.poll(async () => (await state())?.phase, { timeout: 12000 }).toBe('blocked')
    writeFileSync(join(root, 'release'), 'allow first completion', { flag: 'wx' })
  })
  await stage(
    'settled',
    async () => {
      await expect(action('resume')).toBeEnabled({ timeout: 65000 })
      const before = await state()
      assert.equal(before.totalEstimatedUsdCents, 30)
      assert.deepEqual(
        before.tasks.map((t) => t.state),
        ['succeeded', 'queued']
      )
    },
    80000
  )
  await stage('resume', () => nativeClick('Resume'))
  await stage(
    'completion',
    async () => {
      const receipt = join(root, 'end.json')
      await expect
        .poll(() => existsSync(receipt) || existsSync(join(root, 'failure.json')), {
          timeout: 120000
        })
        .toBe(true)
      assert(existsSync(receipt))
      assert(projectOutcome(JSON.parse(readFileSync(receipt, 'utf8'))))
      const final = await state()
      assert.equal(final.phase, 'completed')
      assert.equal(final.totalEstimatedUsdCents, 60)
      assert.deepEqual(
        final.tasks.map((t) => t.state),
        ['succeeded', 'succeeded']
      )
      assert.equal(new Set(final.tasks.map((t) => t.dispatchId)).size, 2)
      await expect(page.locator('[data-harness-action]')).toHaveCount(0)
    },
    135000
  )
  await stage('history', async () => {
    const final = await state()
    assert(final.history.some((item) => item.phase === 'resumable' && item.completed === 1))
    await page.locator('section details summary').filter({ hasText: 'Session history' }).click()
    for (const task of final.tasks) {
      await expect(page.locator('section code').filter({ hasText: task.dispatchId })).toBeVisible()
    }
    await checkHidden()
  })
}
