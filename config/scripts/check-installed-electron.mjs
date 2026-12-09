import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { _electron } from '@playwright/test'

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Installed Electron checks require a disposable GitHub-hosted runner')
}
const executablePath = process.argv[2]
if (!executablePath) {
  throw new Error('Supply the ordinarily installed executable')
}
const evidence = join(process.cwd(), 'dist', 'installed-electron')
mkdirSync(evidence, { recursive: true })
const result = {
  launch: 'NOT_RUN',
  packagedMain: 'NOT_RUN',
  hiddenRenderer: 'NOT_RUN',
  executionEntry: 'NOT_RUN',
  ungrantedRead: 'NOT_RUN',
  shutdown: 'NOT_RUN',
  processTreeCleanup: 'UNVERIFIABLE',
  authorizationAndExecution: 'NOT_RUN',
  successReopenCancellationRevocationAndLateCompletion: 'NOT_RUN'
}
let application
let child
try {
  application = await _electron.launch({
    executablePath,
    args: [],
    timeout: 60000,
    env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', DEBUG: 'pw:browser' }
  })
  child = application.process()
  result.quitDiagnostics = []
  application.on('console', (message) => {
    const text = message.text()
    if (/quit|shutdown|teardown|window.*clos/i.test(text) && result.quitDiagnostics.length < 40) {
      result.quitDiagnostics.push({ at: new Date().toISOString(), text: text.slice(0, 1000) })
    }
  })
  result.launch = 'PASS'
  const page = await application.firstWindow({ timeout: 60000 })
  await page.waitForLoadState('domcontentloaded')
  const main = await application.evaluate(({ app, BrowserWindow }) => ({
    packaged: app.isPackaged,
    userData: app.getPath('userData'),
    windows: BrowserWindow.getAllWindows().map((window) => ({
      visible: window.isVisible(),
      preferences: window.webContents.getLastWebPreferences()
    }))
  }))
  assert.equal(main.packaged, true)
  assert(main.windows.length > 0)
  assert(
    main.windows.every(
      (window) =>
        !window.visible &&
        window.preferences.sandbox === true &&
        window.preferences.contextIsolation === true &&
        window.preferences.nodeIntegration === false
    )
  )
  result.main = main
  result.packagedMain = 'PASS'
  await page.waitForFunction(async () => window.api?.sessionNativeExecution?.enabled(), null, {
    timeout: 45000,
    polling: 250
  })
  result.executionEntry = 'PASS'
  const denied = await page.evaluate(() =>
    window.api.sessionNativeExecution.readAttempt({
      projectId: 'ungranted-project',
      workspaceId: 'ungranted-workspace',
      attemptId: 'ungranted-attempt'
    })
  )
  assert.equal(denied.availability, 'NOT_PROVEN')
  result.ungrantedRead = 'PASS'
  assert((await page.locator('body').textContent()).trim().length > 0)
  result.hiddenRenderer = 'PASS'
  const cdp = await page.context().newCDPSession(page)
  try {
    const shot = await Promise.race([
      cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Hidden capture timeout')), 15000)
      )
    ])
    writeFileSync(join(evidence, 'renderer.png'), Buffer.from(shot.data, 'base64'))
    result.screenshot = 'PASS'
  } catch (error) {
    result.screenshot = `NOT_RUN: ${String(error)}`
  }
  await cdp.detach()
} catch (error) {
  result.error = String(error)
  throw error
} finally {
  try {
    if (application) {
      await Promise.race([
        application.close(),
        new Promise((_, reject) => {
          const deadline = setTimeout(
            () => reject(new Error('Installed application close timeout')),
            45000
          )
          deadline.unref()
        })
      ])
      result.rootExit = { pid: child.pid, exitCode: child.exitCode, signalCode: child.signalCode }
      result.shutdown =
        child.exitCode !== null || child.signalCode !== null ? 'PASS_ROOT_EXIT' : 'UNVERIFIABLE'
    }
  } catch (error) {
    result.shutdown = 'UNVERIFIABLE'
    result.shutdownError = String(error)
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
    process.exitCode = 1
  } finally {
    writeFileSync(join(evidence, 'results.json'), `${JSON.stringify(result, null, 2)}\n`)
  }
}
