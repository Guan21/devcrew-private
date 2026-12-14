import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, resolve } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'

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
  'map',
  'localDefault',
  'personalSetup',
  'manualActivation',
  'idle',
  'lan',
  'controls',
  'adapterSelection',
  'cdp',
  'localReturn',
  'draftCleared',
  'shutdown',
  'noTeamIdentity'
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
  networkAcceptance: 'NOT_RUN',
  pairingAcceptance: 'NOT_RUN',
  adapterCase: 'NOT_RUN',
  descendantExitClaimed: false
}
const temp = realpathSync.native(env.RUNNER_TEMP)
const output = join(temp, 'lan-installed.json')
const installation = join(temp, 'devcrew-installed-candidate')
const workspace = resolve('p')
let app, child, page, profile, expect, native, target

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
  } catch {
    report.stages[name] = 'FAIL'
    report.errorCategory ??= name
    throw new Error('Installed LAN check failed')
  }
}

async function checkHidden() {
  const current = await app.evaluate(({ app, BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows()
    return {
      packaged: app.isPackaged,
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

function checkFreshProfile() {
  const root = join(profile, 'profiles', 'local-default')
  assert(lstatSync(root).isDirectory())
  for (const name of ['lan-team', 'session-native-admission-evidence']) {
    assert.equal(lstatSync(join(root, name), { throwIfNoEntry: false }), undefined)
  }
}

async function idle() {
  let state
  await expect
    .poll(
      async () => {
        state = await page.evaluate(() =>
          window.api.projectSource.lanTeam.command({ type: 'status' })
        )
        return state?.mode === 'idle' && !state.error
      },
      { timeout: 10000 }
    )
    .toBe(true)
  assert.deepEqual(Object.keys(state).sort(), ['addresses', 'interfaceNames', 'mode'])
  assert(
    Array.isArray(state.addresses) && state.interfaceNames && !Array.isArray(state.interfaceNames)
  )
  for (const [address, name] of Object.entries(state.interfaceNames)) {
    assert(state.addresses.includes(address))
    assert(typeof name === 'string' && name.length > 0 && name.length <= 32 && name === name.trim())
    assert(!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name))
  }
  checkFreshProfile()
  return state
}

async function checkAdapterSelection() {
  const panel = role(page, 'tabpanel', 'Team')
  const state = await idle()
  const count = state.addresses.length
  report.adapterCase = count === 0 ? 'NO_ADDRESS' : count === 1 ? 'SINGLE' : 'MULTIPLE'
  const picker = role(panel, 'combobox', 'LAN address')
  const team = panel.getByLabel('Team name', { exact: true })
  const create = role(panel, 'button', 'Create team')
  await team.fill('QA studio')
  if (!count) {
    await expect(picker).toHaveCount(0)
    await expect(panel.getByText('No LAN address available', { exact: true })).toBeVisible()
    await expect(create).toBeDisabled()
  } else {
    await expect(picker).toBeVisible()
    const ip = state.addresses[count - 1]
    const label = state.interfaceNames[ip]
    if (count > 1) {
      await expect(create).toBeDisabled()
      await expect(picker).toHaveAttribute('data-placeholder', '')
      await picker.click()
      await role(page, 'option', label ? `${label} · ${ip}` : ip).click()
    }
    await expect(picker).toContainText(ip)
    if (label) {
      await expect(picker).toContainText(label)
    }
    await expect(create).toBeEnabled()
  }
  await team.fill('')
  await expect(create).toBeDisabled()
  await idle()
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
async function local() {
  await expect(role(page, 'tab', 'Personal')).toHaveAttribute('aria-selected', 'true')
  const panel = role(page, 'tabpanel', 'Personal')
  await expect(panel).toBeVisible()
  await expect(
    panel.getByRole('status').filter({ hasText: 'No authorized project-state source' })
  ).toBeVisible()
  await expect(page.locator('[data-native-submit]')).toHaveCount(0)
  await expect(role(page, 'tab', 'Team')).toHaveAttribute('aria-selected', 'false')
}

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
      (file) => file.isFile() && file.name.toLowerCase() === 'devcrew.exe'
    )
    assert.equal(entries.length, 1)
    executable = join(installation, entries[0].name)
    profile = mkdtempSync(join(temp, 'lan-ui-'))
  })
  await stage(
    'launch',
    async () => {
      const clean = { ...env, NODE_ENV: 'production', ORCA_BACKGROUND_LAUNCH: '1' }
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
          typeof window.api?.projectSource?.lanTeam?.command === 'function'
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
      await page.addLocatorHandler(role(page, 'button', 'Dismiss tour'), async (button) =>
        button.click()
      )
    },
    120000
  )
  await stage('map', async () => {
    const launcher = role(page, 'button', 'Project Map')
    await launcher.click({ timeout: 30000 })
    await expect(role(page, 'tablist', 'Work mode')).toBeVisible({ timeout: 20000 })
  })
  await stage('localDefault', local)
  await stage('personalSetup', async () => {
    const personal = role(page, 'tabpanel', 'Personal')
    await expect(personal.getByText('Your agents and projects', { exact: true })).toBeVisible()
    await role(personal, 'button', 'Add project').click()
    const add = role(page, 'dialog', 'Add a project')
    await expect(add).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(add).toHaveCount(0)
    await local()
    checkFreshProfile()
  })
  await stage('manualActivation', async () => {
    await role(page, 'tab', 'Personal').press('ArrowRight')
    await expect
      .poll(() => role(page, 'tab', 'Team').evaluate((el) => document.activeElement === el))
      .toBe(true)
    await local()
    await expect(role(page, 'tabpanel', 'Team')).toHaveCount(0)
    checkFreshProfile()
  })
  await stage('idle', idle)
  await stage('lan', async () => {
    const tab = role(page, 'tab', 'Team')
    await tab.press('Enter')
    await expect(tab).toHaveAttribute('aria-selected', 'true')
    await expect(role(page, 'tab', 'Personal')).toHaveAttribute('aria-selected', 'false')
  })
  await stage('controls', async () => {
    const panel = role(page, 'tabpanel', 'Team')
    await expect(panel).toBeVisible()
    for (const name of ['LAN Team', 'Create a team', 'Join a team']) {
      await expect(role(panel, 'heading', name)).toBeVisible({ timeout: 10000 })
    }
    for (const name of ['Create team', 'Request to join']) {
      await expect(role(panel, 'button', name)).toBeVisible()
      await expect(role(panel, 'button', name)).toBeDisabled()
    }
    await expect(role(panel, 'button', 'Scan LAN')).toBeVisible()
    const invite = panel.getByLabel('One-time invite', { exact: true })
    await expect(invite).toHaveAttribute('type', 'password')
    await expect(invite).toHaveValue('')
    await expect(panel.getByRole('alert')).toHaveCount(0)
    await idle()
  })
  await stage('adapterSelection', checkAdapterSelection)
  await stage(
    'cdp',
    async () => {
      await checkHidden()
      const cdp = await page.context().newCDPSession(page)
      try {
        const metrics = await cdp.send('Page.getLayoutMetrics')
        assert(
          metrics.cssLayoutViewport.clientWidth > 0 && metrics.cssLayoutViewport.clientHeight > 0
        )
        const box = await role(page, 'tabpanel', 'Team').boundingBox()
        assert(box && box.width > 0 && box.height > 0)
        assert(box.x < metrics.cssLayoutViewport.clientWidth && box.x + box.width > 0)
        assert(box.y < metrics.cssLayoutViewport.clientHeight && box.y + box.height > 0)
        report.screenshotCaptured = await limit(() => capture(cdp), 7000).catch(() => false)
        report.screenshotStatus = report.screenshotCaptured ? 'CAPTURED' : 'NOT_RUN'
      } finally {
        await cdp.detach()
      }
    },
    20000
  )
  await stage('localReturn', async () => {
    await role(page, 'tabpanel', 'Team')
      .getByLabel('One-time invite', { exact: true })
      .fill('unsent-test-draft')
    await role(page, 'tab', 'Personal').click()
    await local()
    await expect(role(page, 'tabpanel', 'Team')).toHaveCount(0)
    await checkHidden()
    await delay(1250)
    await idle()
  })
  await stage('draftCleared', async () => {
    await role(page, 'tab', 'Team').click()
    await expect(
      role(page, 'tabpanel', 'Team').getByLabel('One-time invite', { exact: true })
    ).toHaveValue('')
    await role(page, 'tab', 'Personal').click()
    await local()
    await checkHidden()
    checkFreshProfile()
  })
}

async function shutdown() {
  const exited = child.exitCode !== null || child.signalCode !== null
  assert(!exited)
  const finished = once(child, 'exit')
  const close = app.close()
  await Promise.all([close, finished])
  assert.equal(child.exitCode, 0)
  assert.equal(child.signalCode, null)
  report.rootExit = 'PASS_ROOT_EXIT'
  const exit = native.readExit(target)
  assert(exit.exited && exit.retainedIdentityMatches && exit.exitCodeAvailable)
  assert.equal(exit.exitCode, 0)
  report.mainExit = 'PASS_MAIN_EXIT'
}

try {
  await run()
} catch {
  report.errorCategory ??= 'launch'
} finally {
  if (app && child) {
    await stage('shutdown', shutdown, 45000).catch(() => {})
  }
  if (profile) {
    await stage('noTeamIdentity', async () => checkFreshProfile()).catch(() => {})
  }
  if (!report.errorCategory && stageNames.every((name) => report.stages[name] === 'PASS')) {
    report.status = 'PASS_ENTRY_ONLY'
  }
  writeFileSync(output, JSON.stringify(report, null, 2), { flag: 'wx' })
  process.exit(report.status === 'PASS_ENTRY_ONLY' ? 0 : 1)
}
