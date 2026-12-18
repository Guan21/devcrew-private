import { candidateSampler, expectedBetaVersion } from './candidate-roles.mjs'
import { exercise, marker, stageNames as workflowStages } from './harness-flow.mjs'
import { publicCode, runtimeFault } from './harness-checks.mjs'
import { runProcess } from './run-process.mjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { once } from 'node:events'

const { env } = process
if (
  process.platform !== 'win32' ||
  process.arch !== 'x64' ||
  env.GITHUB_ACTIONS !== 'true' ||
  env.GITHUB_REPOSITORY !== 'Guan21/devcrew-private' ||
  env.RUNNER_ENVIRONMENT !== 'github-hosted' ||
  env.RUNNER_OS !== 'Windows' ||
  env.RUNNER_ARCH !== 'X64' ||
  env.ORCA_BACKGROUND_LAUNCH !== '1' ||
  env.ORCA_DISPOSABLE_NATIVE_UI !== '1' ||
  !env.RUNNER_TEMP ||
  !isAbsolute(env.RUNNER_TEMP) ||
  !env.GITHUB_WORKSPACE ||
  realpathSync.native(env.GITHUB_WORKSPACE) !== realpathSync.native('.')
) {
  throw new Error('Disposable Windows component runner required')
}

const stageNames = [
  'identity',
  'launch',
  'hidden',
  'preload',
  'onboarding',
  ...workflowStages,
  'shutdown'
]
const report = {
  schemaVersion: 1,
  status: 'FAIL',
  errorCategory: null,
  stages: Object.fromEntries(stageNames.map((key) => [key, 'NOT_RUN'])),
  screenshotCaptured: false,
  screenshotStatus: 'NOT_RUN',
  rootExit: 'UNVERIFIABLE',
  mainExit: 'UNVERIFIABLE',
  processBinding: 'NOT_RUN',
  realModel: 'NOT_RUN',
  offlineProvider: true,
  descendantExitClaimed: false
}
const temp = realpathSync.native(env.RUNNER_TEMP)
const output = join(temp, 'harness-installed.json')
const installation = join(temp, 'devcrew-installed-candidate')
const workspace = resolve('p')
let root, clean, app, child, page, profile, expect, native, target

async function limit(work, milliseconds) {
  let timer
  try {
    return await Promise.race([
      work(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout')), milliseconds)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function stage(name, work, timeout = 60000) {
  try {
    await limit(work, timeout)
    report.stages[name] = 'PASS'
  } catch (error) {
    if (name.startsWith('map') && page && !page.isClosed()) {
      report.mapState = await limit(
        () =>
          page.evaluate(() => {
            const workModes = document.querySelector('[role="tablist"][aria-label="Work mode"]')
            return {
              route: !!document.querySelector('button[aria-current="page"]'),
              dialog: !!document.querySelector('[role="dialog"]'),
              modes: !!workModes,
              hidden: !!workModes?.closest('[aria-hidden="true"]'),
              firstSelected:
                workModes?.querySelector('[role="tab"]')?.getAttribute('aria-selected') === 'true',
              views: !!document.querySelector('[role="tablist"][aria-label="Project views"]'),
              snapshot: !!document.querySelector('[data-harness-map]')
            }
          }),
        3000
      ).catch(() => null)
    }
    report.fault ??= publicCode(error?.code)
    report.stages[name] = 'FAIL'
    report.errorCategory ??= name
    throw new Error('Installed Harness check failed')
  }
}

async function checkHidden() {
  const current = await app.evaluate(({ app, BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows()
    return {
      packaged: app.isPackaged,
      version: app.getVersion(),
      pid: process.pid,
      exe: app.getPath('exe'),
      data: app.getPath('userData'),
      safe:
        windows.length > 0 &&
        windows.every((window) => {
          const prefs = window.webContents.getLastWebPreferences()
          return (
            !window.isVisible() &&
            prefs.sandbox === true &&
            prefs.contextIsolation === true &&
            prefs.nodeIntegration === false
          )
        })
    }
  })
  assert(current.packaged && current.safe)
  assert.equal(current.version, expectedBetaVersion(process.env.ORCA_BUILD_COMMIT))
  // Playwright can retain a Windows command wrapper while CDP observes its Electron child.
  target ??= native.bind(child.pid, current.pid, realpathSync.native(executable))
  const observed = native.identity(target)
  assert.equal(observed.rootPid, child.pid)
  assert.equal(observed.pid, current.pid)
  assert.equal(observed.driverPid, process.pid)
  report.processBinding = observed.rootPid === observed.pid ? 'DIRECT' : 'OWNED_WRAPPER'
  assert.equal(realpathSync.native(current.exe), realpathSync.native(executable))
  assert.equal(realpathSync.native(current.data), realpathSync.native(profile))
}

// Hidden renderers may return a blank frame. Keep this observation separate from DOM checks.
async function capture(cdp) {
  const { data } = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false
  })
  if (!data || data.length > 16 * 1024 * 1024) {
    return false
  }
  return app.evaluate(({ nativeImage }, png) => {
    const image = nativeImage.createFromBuffer(Buffer.from(png, 'base64'))
    if (image.isEmpty()) {
      return false
    }
    const bitmap = image.toBitmap()
    let baseline,
      contrasting = 0
    for (let i = 0; i + 3 < bitmap.length; i += 4) {
      if (bitmap[i + 3] < 200) {
        continue
      }
      const light = bitmap[i] + bitmap[i + 1] + bitmap[i + 2]
      baseline ??= light
      if (Math.abs(light - baseline) > 96 && ++contrasting >= 128) {
        return true
      }
    }
    return false
  }, data)
}

const role = (owner, type, name) => owner.getByRole(type, { name, exact: true })
let sampleRoles
let executable
async function run() {
  let electron
  await stage('identity', async () => {
    const product = createRequire(join(workspace, 'package.json'))
    native = product(resolve('w/acceptance-win-ui/build/Release/native_dialogs.node'))
    const playwright = product('@playwright/test')
    expect = playwright.expect
    electron = playwright._electron
    assert.match(env.ORCA_BUILD_COMMIT, /^[a-f0-9]{40}$/)
    assert.match(env.PRODUCT_TREE, /^[a-f0-9]{40}$/)
    const resources = join(installation, 'resources')
    const identity = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
    assert.equal(identity.commit, env.ORCA_BUILD_COMMIT)
    assert.equal(identity.tree, env.PRODUCT_TREE)
    assert.equal(identity.dirty, false)
    assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/)
    assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]{0,19}$/)
    report.productSha = identity.commit
    report.productTree = identity.tree
    report.harnessSha = env.GITHUB_SHA
    report.runId = env.GITHUB_RUN_ID
    const digest = createHash('sha256')
    for await (const chunk of createReadStream(join(resources, 'app.asar'))) {
      digest.update(chunk)
    }
    assert.equal(identity.appAsarSha256, digest.digest('hex'))
    report.appAsarSha256 = identity.appAsarSha256
    const entries = readdirSync(installation, { withFileTypes: true }).filter(
      (file) => file.isFile() && file.name.toLowerCase() === 'devcrew beta.exe'
    )
    assert.equal(entries.length, 1)
    executable = join(installation, entries[0].name)
    sampleRoles = candidateSampler(join(workspace, 'dist'), executable)
    if (sampleRoles) {
      report.roles = { beforeLaunch: await sampleRoles() }
    }
    profile = mkdtempSync(join(temp, 'harness-ui-'))
    root = mkdtempSync(join(temp, 'harness-steps-'))
  })
  await stage(
    'launch',
    async () => {
      clean = {
        ...env,
        ORCA_USER_DATA_PATH: profile,
        NODE_ENV: 'production',
        ORCA_BACKGROUND_LAUNCH: '1'
      }
      for (const key of Object.keys(clean)) {
        if (
          /^(ORCA_E2E|ORCA_DEV_|ORCA_ISOLATED_NATIVE_BUILD|ELECTRON_RUN_AS_NODE|NODE_OPTIONS|GITHUB_|GH_TOKEN|ACTIONS_|DEBUG)/i.test(
            key
          )
        ) {
          delete clean[key]
        }
      }
      app = await electron.launch({
        executablePath: executable,
        args: [`--user-data-dir=${profile}`, '--lang=en-US'],
        env: clean,
        timeout: 90000
      })
      child = app.process()
      page = await app.firstWindow({ timeout: 60000 })
      page.setDefaultTimeout(15000)
      await page.waitForLoadState('domcontentloaded')
    },
    170000
  )
  await stage('hidden', checkHidden)
  await stage('preload', async () => {
    assert.equal(
      await page.evaluate(
        () =>
          window.top === window &&
          location.protocol === 'file:' &&
          typeof window.api?.harnessControl?.request === 'function'
      ),
      true
    )
  })
  await stage(
    'onboarding',
    async () => {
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
      const promo = role(page, 'dialog', 'Let agents drive DevCrew with the DevCrew CLI')
      await page.addLocatorHandler(promo, async (dialog) => role(dialog, 'button', 'Close').click())
      for (const name of [/^Jump to a worktree with(?: .+)?$/, /^Dictate into any pane$/]) {
        const tip = page.getByRole('dialog', { name })
        await page.addLocatorHandler(tip, (dialog) => role(dialog, 'button', 'Close').click())
      }
      await page.addLocatorHandler(role(page, 'button', 'Dismiss tour'), async (button) =>
        button.click()
      )
    },
    120000
  )
  if (sampleRoles) {
    report.roles.afterOnboarding = await sampleRoles()
  }
  const screenshot = async () => {
    const cdp = await page.context().newCDPSession(page)
    try {
      const metrics = await cdp.send('Page.getLayoutMetrics')
      assert(
        metrics.cssLayoutViewport.clientWidth > 0 && metrics.cssLayoutViewport.clientHeight > 0
      )
      report.screenshotCaptured = await limit(() => capture(cdp), 7000).catch(() => false)
      report.screenshotStatus = report.screenshotCaptured ? 'CAPTURED' : 'NOT_RUN'
    } finally {
      await cdp.detach()
    }
  }
  const cli = join(installation, 'resources', 'bin', 'orca.exe')
  await exercise({
    page,
    expect,
    stage,
    root,
    target,
    profile,
    clean,
    cli,
    native,
    checkHidden,
    screenshot
  })
}

async function shutdown() {
  const exited = child.exitCode !== null || child.signalCode !== null
  assert(!exited)
  const finished = once(child, 'exit')
  report.quitStage = 'REQUEST'
  // An inherited pipe can outlive the processes. Preserve both exit observations separately.
  const close = app.close().then(
    () => true,
    () => false
  )
  await finished
  report.launcherExited = true
  report.quitStage = 'LAUNCHER'
  assert.equal(child.exitCode, 0)
  assert.equal(child.signalCode, null)
  report.rootExit = 'PASS_ROOT_EXIT'
  report.quitStage = 'MAIN'
  const exit = native.readExit(target)
  assert(exit.exited && exit.retainedIdentityMatches && exit.exitCodeAvailable)
  assert.equal(exit.exitCode, 0)
  report.mainExit = 'PASS_MAIN_EXIT'
  report.closeReturned = await limit(() => close, 5000).catch(() => false)
  report.quitStage = 'CLEAN'
}

try {
  await run()
} catch {
  report.errorCategory ??= 'unexpected'
} finally {
  if (root) {
    report.coordinator = marker(root, 'coordinator')
    report.worker = marker(root, 'worker')
    try {
      Object.assign(
        report,
        runtimeFault(JSON.parse(readFileSync(join(root, 'failure.json'), 'utf8')))
      )
    } catch {
      /* No CLI category available. */
    }
    if (report.errorCategory && clean) {
      try {
        const { run } = JSON.parse(readFileSync(join(root, 'run.json'), 'utf8'))
        assert.match(run, /^run_[\w-]{1,120}$/)
        for (const key of ['task', 'worker']) {
          const check = await runProcess(
            join(installation, 'resources', 'bin', 'orca.exe'),
            ['orchestration', `${key}-list`, '--run', run, '--json'],
            { cwd: root, env: clean, timeoutMs: 8000 }
          )
          assert.equal(check.exitCode, 0)
          const rows = JSON.parse(check.stdout).result[`${key}s`]
          assert(Array.isArray(rows) && rows.length <= 12)
          report[`${key}Inventory`] = rows.map((row) => {
            const value = row.status ?? row.workerState
            return typeof value === 'string' &&
              /^(ready|pending|dispatched|failed|starting|start_unknown|completed|succeeded|stopped|blocked|abandoned)$/.test(
                value
              )
              ? value
              : 'other'
          })
        }
      } catch {
        /* Never retry an unknown outcome. */
      }
    }
    try {
      const value = readFileSync(join(root, 'worker-gap.txt'), 'utf8')
      if (
        /^(identity|terminal|outcome|missing_status|stale_status|liveness|attention)$/.test(value)
      ) {
        report.gap = value
      }
    } catch {
      /* No gap was reported. */
    }
    try {
      const kind = readFileSync(join(root, 'error-kind.txt'), 'utf8')
      if (
        /^(?:runtime_unverified|run_changed|worker_unverifiable|worker_identity|worker_not_running|worker_not_ready|launch_unconfirmed|human_input|invalid_argument|consumer_fenced|timeout|task_blocked_or_failed|completion_unverified|worker_not_found|review_evidence|review_message|review_inbox|review_dispatch|checkpoint_changed|harness_control_unavailable|harness_staging_incomplete)$/.test(
          kind
        )
      ) {
        report.cliError = kind
      }
    } catch {
      /* No structured failure. */
    }
  }
  if (report.errorCategory && target) {
    try {
      native.cancelOwnedDialogs(target)
    } catch {
      /* Separate shutdown result below. */
    }
  }
  if (app && child) {
    if (sampleRoles) {
      report.roles.beforeQuit = await sampleRoles()
    }
    await stage('shutdown', shutdown, 65000).catch(() => {})
    if (sampleRoles) {
      report.roles.afterQuit = await sampleRoles()
    }
  }
  if (!report.errorCategory && stageNames.every((name) => report.stages[name] === 'PASS')) {
    report.status = 'PASS_INSTALLED_FIXTURE'
  }
  writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  process.exit(report.status === 'PASS_INSTALLED_FIXTURE' ? 0 : 1)
}
