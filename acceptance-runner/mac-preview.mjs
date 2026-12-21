import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  lstatSync,
  createReadStream
} from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { content, digest } from './harness-checks.mjs'

export function requireMacRunner(env) {
  assert(process.platform === 'darwin' && ['arm64', 'x64'].includes(process.arch))
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_REPOSITORY, 'Guan21/devcrew-private')
  assert.equal(env.GITHUB_REF, 'refs/heads/ci/devcrew-internal-beta-20261216')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.RUNNER_OS, 'macOS')
  assert.equal(env.TARGET, `macos-${process.arch}`)
  assert.equal(env.ORCA_BACKGROUND_LAUNCH, '1')
  assert.equal(env.ORCA_DISPOSABLE_NATIVE_UI, '1')
  assert.equal(realpathSync.native(env.GITHUB_WORKSPACE), realpathSync.native('.'))
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/)
  assert.match(env.GITHUB_RUN_ID, /^[0-9]{8,18}$/)
}

export function assertPreview(data) {
  assert.equal(data.ok, true)
  const p = data.result
  assert.equal(p.effect, 'preview')
  assert.equal(p.workersStarted, 0)
  assert.equal(p.digest, digest)
  assert.deepEqual(p.order, ['make', 'verify'])
}

export function assertHidden(proof) {
  for (const name of ['hidden', 'packaged', 'sandboxed', 'identity', 'isolated']) {
    assert.equal(proof[name], true)
  }
}

async function exercise(env) {
  requireMacRunner(env)
  const temp = realpathSync.native(env.RUNNER_TEMP)
  const appDir = join(temp, 'devcrew-installed-candidate', 'DevCrew Beta.app')
  const resources = join(appDir, 'Contents', 'Resources')
  const executablePath = join(appDir, 'Contents', 'MacOS', 'DevCrew Beta')
  const cli = join(resources, 'bin', 'orca')
  const stages = [
    'identity',
    'cliPlan',
    'hiddenLaunch',
    'onboarding',
    'harnessImport',
    'desktopPreview',
    'personal',
    'teamIdle',
    'returnPersonal',
    'shutdown'
  ]
  const report = {
    productSha: env.ORCA_BUILD_COMMIT,
    productTree: env.PRODUCT_TREE,
    platform: env.TARGET,
    harnessSha: env.GITHUB_SHA,
    runId: env.GITHUB_RUN_ID,
    runAttempt: env.GITHUB_RUN_ATTEMPT,
    status: 'FAIL',
    errorCategory: null,
    appAsarSha256: null,
    realModel: 'NOT_RUN',
    physicalLAN: 'NOT_RUN',
    agentExecution: 'NOT_RUN',
    stages: Object.fromEntries(stages.map((k) => [k, 'NOT_RUN']))
  }
  let app
  async function check(stage, work) {
    report.stages[stage] = 'FAIL'
    try {
      await work()
      report.stages[stage] = 'PASS'
    } catch (e) {
      report.errorCategory ??= stage
      throw e
    }
  }
  const req = createRequire(resolve('p/package.json'))
  const profile = mkdtempSync(join(temp, 'mac-qa-'))
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) =>
        !/^(GITHUB_|GH_|ACTIONS_|ORCA_DEV_|ORCA_E2E|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|DEBUG)/i.test(
          key
        )
    )
  )
  Object.assign(clean, { ORCA_USER_DATA_PATH: profile, NODE_ENV: 'production' })
  const verify = async () => {
    const proof = await app.evaluate(({ app, BrowserWindow }, profile) => {
      const windows = BrowserWindow.getAllWindows()
      return {
        packaged: app.isPackaged,
        identity: app.getVersion() === '1.4.197-beta.3' && app.getName() === 'DevCrew Beta',
        isolated: app.getPath('userData') === profile,
        hidden: windows.length > 0 && windows.every((w) => !w.isVisible()),
        sandboxed: windows.every((w) => {
          const p = w.webContents.getLastWebPreferences()
          return p.sandbox === true && p.contextIsolation === true && p.nodeIntegration === false
        })
      }
    }, profile)
    assertHidden(proof)
  }
  try {
    await check('identity', async () => {
      for (const path of [cli, executablePath, join(resources, 'app.asar')]) {
        assert(lstatSync(path).isFile())
        assert.equal(relative(path, realpathSync.native(path)), '')
      }
      const identity = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
      const hash = createHash('sha256')
      for await (const bytes of createReadStream(join(resources, 'app.asar'))) {
        hash.update(bytes)
      }
      report.appAsarSha256 = hash.digest('hex')
      assert.equal(report.appAsarSha256, identity.appAsarSha256)
      assert.equal(identity.commit, report.productSha)
      assert.equal(identity.tree, report.productTree)
      assert.equal(identity.dirty, false)
    })
    await check('cliPlan', async () => {
      const { runProcess } = req('./out/shared/child-process/run-process.js')
      const input = join(temp, 'qa-plan.json')
      writeFileSync(input, content, { flag: 'wx', mode: 0o600 })
      const r = await runProcess({
        program: cli,
        args: ['harness', 'plan', '--file', input, '--json'],
        cwd: temp,
        env: clean,
        timeoutMs: 30000,
        maxOutputBytes: 128 * 1024
      })
      assert.equal(r.code, 0)
      assert(!r.timedOut && !r.outputTruncated && !r.signal)
      assertPreview(JSON.parse(r.stdout))
    })
    const { expect, _electron } = req('@playwright/test')
    let page
    const role = (root, kind, name) => root.getByRole(kind, { name, exact: true })
    const button = (name) => role(page, 'button', name)
    await check('hiddenLaunch', async () => {
      app = await _electron.launch({
        executablePath,
        args: [`--user-data-dir=${profile}`, '--lang=en-US'],
        env: clean,
        timeout: 75000
      })
      page = await app.firstWindow({ timeout: 60000 })
      page.setDefaultTimeout(20000)
      await page.waitForLoadState('domcontentloaded')
      await verify()
    })
    await check('onboarding', async () => {
      const overlay = page.locator('[data-onboarding-overlay]')
      await expect(overlay).toBeVisible({ timeout: 60000 })
      const danger = role(overlay, 'checkbox', 'Yolo / Dangerously skip permissions')
      if (await danger.isVisible()) {
        await danger.uncheck()
      }
      await role(overlay.locator('footer'), 'button', 'Skip to project setup').click()
      const add = role(page, 'dialog', 'Add a project')
      await expect(add).toBeVisible({ timeout: 30000 })
      await page.keyboard.press('Escape')
      await expect(add).toHaveCount(0)
      await page.addLocatorHandler(
        role(page, 'dialog', 'Let agents drive DevCrew with the DevCrew CLI'),
        async (dialog) => role(dialog, 'button', 'Close').click()
      )
      await page.addLocatorHandler(button('Dismiss tour'), async () =>
        button('Dismiss tour').click()
      )
      await verify()
    })
    await check('harnessImport', async () => {
      if (!(await page.locator('[data-harness-launcher]').isVisible())) {
        await button('Automations').click()
      }
      await page.locator('[data-harness-launcher]').click()
      await role(page, 'tab', 'Import').click()
      await page.locator('#harness-file').setInputFiles({
        name: 'blocks.json',
        mimeType: 'application/json',
        buffer: Buffer.from(content)
      })
      await expect(page.locator('#harness-source')).toHaveValue(content)
    })
    await check('desktopPreview', async () => {
      await button('Preview workflow').click()
      await expect(page.locator('[data-manifest-digest]')).toHaveAttribute(
        'data-manifest-digest',
        digest
      )
      await button('Use imported file').click()
      await page.locator('#harness-run').waitFor()
      await page.keyboard.press('Escape')
      await expect(page.locator('#harness-run')).toHaveCount(0)
      await verify()
    })
    const mode = (name) => role(role(page, 'tablist', 'Work mode'), 'tab', name)
    await check('personal', async () => {
      await button('Project Map').click()
      await expect(mode('Personal')).toHaveAttribute('aria-selected', 'true', { timeout: 15000 })
      await verify()
    })
    await check('teamIdle', async () => {
      await mode('Team').click()
      for (const name of ['Create a team', 'Join a team']) {
        await expect(role(role(page, 'tabpanel', 'Team'), 'heading', name)).toBeVisible({
          timeout: 15000
        })
      }
      await verify()
    })
    await check('returnPersonal', async () => {
      await mode('Personal').click()
      await expect(mode('Personal')).toHaveAttribute('aria-selected', 'true')
      await verify()
    })
  } catch {
    report.errorCategory ??= 'unavailable'
  } finally {
    if (app) {
      await check('shutdown', async () => {
        const child = app.process()
        await Promise.race([
          app.close(),
          new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 35000).unref())
        ])
        assert.equal(child.exitCode, 0)
        assert.equal(child.signalCode, null)
      }).catch(() => {})
    }
    if (!report.errorCategory && Object.values(report.stages).every((v) => v === 'PASS')) {
      report.status = 'PASS_INSTALLED_PREVIEW'
    }
    writeFileSync(join(temp, 'mac-preview.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  }
  return report.status === 'PASS_INSTALLED_PREVIEW'
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  process.exit((await exercise(process.env)) ? 0 : 1)
}
