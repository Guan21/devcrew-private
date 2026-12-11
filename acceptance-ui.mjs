import { _electron, expect } from '@playwright/test'
import { mkdir, writeFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { observeGracefulQuit, withinDeadline } from './acceptance-runner/bounded-operations.mjs'

// Runs inside the renderer; return counts/statuses only, never catalog records or error payloads.
export async function readExecutionPanelDiagnostics({ requestedPath, timeoutMs = 1000 }) {
  const api = window.api
  const read = async (owner, key) => {
    if (typeof owner?.[key] !== 'function') { return { status: 'API_MISSING' } }
    let timer
    try {
      return await Promise.race([
        Promise.resolve().then(() => owner[key]()).then(
          (value) => ({ status: 'READ', value }), () => ({ status: 'ERROR' })
        ),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ status: 'TIMEOUT' }), timeoutMs) })
      ])
    } finally { clearTimeout(timer) }
  }
  const [capability, repos, projects, setups] = await Promise.all([
    read(api?.sessionNativeExecution, 'enabled'), read(api?.repos, 'list'),
    read(api?.projects, 'list'), read(api?.projects, 'listHostSetups')
  ])
  const result = {
    capability: { status: capability.status === 'READ'
      ? capability.value === true ? 'ENABLED' : capability.value === false ? 'DISABLED' : 'INVALID_REPLY'
      : capability.status, source: 'public-sessionNativeExecution.enabled-bridge' },
    reads: Object.fromEntries(Object.entries({ repos, projects, setups }).map(([key, reply]) => [
      key, reply.status === 'READ' && (!Array.isArray(reply.value) || reply.value.length > 1000)
        ? 'INVALID_OR_OVERSIZED_REPLY' : reply.status
    ])),
    localProjectMapping: { status: 'UNVERIFIABLE' },
    rendererSelection: 'UNVERIFIABLE_FROM_PUBLIC_READ_APIS'
  }
  if (Object.values(result.reads).some((status) => status !== 'READ')) { return result }
  // Preserve case: a case-only alternate root must never become positive identity evidence.
  const normalize = (value) => typeof value === 'string' ? value.replace(/\\/g, '/').replace(/\/$/, '') : null
  const exactRepos = repos.value.filter((repo) => repo && repo.kind !== 'folder' &&
    typeof repo.id === 'string' && typeof repo.path === 'string' &&
    (!repo.executionHostId || repo.executionHostId === 'local') &&
    (!repo.connectionId || repo.executionHostId === 'local') && normalize(repo.path) === normalize(requestedPath))
  const exactRepoIds = new Set(exactRepos.map((repo) => repo.id))
  const localSetups = new Map()
  for (const setup of setups.value) {
    if (setup?.hostId !== 'local' || !exactRepoIds.has(setup.repoId)) { continue }
    if (!localSetups.has(setup.projectId)) { localSetups.set(setup.projectId, new Set()) }
    localSetups.get(setup.projectId).add(setup.repoId)
  }
  if (projects.value.some((project) => project?.sourceRepoIds?.length > 1000)) {
    result.reads.projects = 'INVALID_OR_OVERSIZED_REPLY'
    return result
  }
  const matches = projects.value.filter((project) => project && Array.isArray(project.sourceRepoIds) &&
    typeof project.id === 'string' && project.sourceRepoIds.some((repoId) => localSetups.get(project.id)?.has(repoId)))
  result.localProjectMapping = {
    status: matches.length === 0 ? 'NO_EXACT_LOCAL_MATCH'
      : matches.length === 1 && exactRepos.length === 1 ? 'UNIQUE_EXACT_LOCAL_MATCH' : 'AMBIGUOUS_EXACT_LOCAL_MATCH',
    exactLocalRepositoryCount: exactRepos.length, matchingProjectCount: matches.length,
    source: 'public-catalog-reads-for-requested-root; renderer-selection-not-observed'
  }
  return result
}

export async function openProjectMap(page, { timeoutMs = 60000 } = {}) {
  const promotion = page.getByRole('dialog', {
    name: 'Let agents drive DevCrew with the DevCrew CLI', exact: true
  })
  await page.addLocatorHandler(promotion, async (dialog) => {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  })
  const panel = page.getByRole('region', { name: 'Session native execution', exact: true })
  const launcher = page.getByRole('button', { name: 'Project Map', exact: true })
  await expect(panel.or(launcher).first()).toBeVisible({ timeout: timeoutMs })
  if (!(await panel.isVisible())) {
    await launcher.click({ timeout: timeoutMs })
  }
  await expect(panel).toBeVisible({ timeout: timeoutMs })
}

// Actual installed executable; all product state changes below use renderer controls/native dialogs.
export async function runAcceptance({ executablePath, repoPath, userDataDir, outDir, uiFactory, exerciseRunningCancellation = false, stopProvider, env = {}, prompt = 'Reply exactly INSTALLED_PERSONAL_UI_OK without using tools.', expectedResult = 'INSTALLED_PERSONAL_UI_OK', sourceSha, providerKind = 'UNSPECIFIED' }) {
  await mkdir(outDir, { recursive: true })
  executablePath = await realpath(executablePath)
  repoPath = await realpath(repoPath)
  const report = { sourceSha, executablePath, repoPath, userDataDir, providerKind, startedAt: new Date().toISOString(), stages: [], status: 'RUNNING', installedUiEvidenceOnly: true, sourceShaVerification: 'external-artifact-provenance-required', modelExecutionClaimed: false, providerExecutionEvidence: 'independent-runner-provider-receipts-required' }
  if (!sourceSha || !uiFactory) throw new Error('sourceSha and uiFactory are required')
  report.additionalScenarios = {
    runningCancellation: { status: 'NOT_RUN', reason: 'Not enabled by runner' },
    providerFailureCleanup: { status: 'NOT_RUN', reason: 'No real provider stop callback supplied' },
    lateResultIsolation: { status: 'NOT_RUN', reason: 'No separately observed late terminal result receipt' }
  }
  let app, child, pid, ui, page, screenshotIndex = 0
  const save = async (stage) => {
    const stem = `${String(++screenshotIndex).padStart(2, '0')}-${stage}`
    if (page && !page.isClosed()) {
      const errors = []
      try {
        await withinDeadline(() => page.screenshot({ path: path.join(outDir, `${stem}.png`), fullPage: true, timeout: 3000 }), 3500, 'Renderer screenshot')
      } catch (error) { errors.push({ operation: 'screenshot', error: String(error) }) }
      try {
        const html = await withinDeadline(() => page.content(), 3000, 'Renderer HTML')
        await writeFile(path.join(outDir, `${stem}.html`), html)
      } catch (error) { errors.push({ operation: 'html', error: String(error) }) }
      if (errors.length) await writeFile(path.join(outDir, `${stem}-capture-errors.json`), JSON.stringify(errors, null, 2))
    }
  }
  const stage = async (name, work) => {
    const entry = { name, startedAt: new Date().toISOString(), status: 'RUNNING' }
    report.stages.push(entry)
    await writeFile(path.join(outDir, 'ui-report.json'), JSON.stringify(report, null, 2))
    try { await work(); entry.status = 'PASS' } catch (error) { entry.status = 'FAIL'; entry.error = String(error?.stack ?? error); throw error } finally {
      entry.endedAt = new Date().toISOString()
      await writeFile(path.join(outDir, 'ui-report.json'), JSON.stringify(report, null, 2))
      try { await save(name) } catch (error) { entry.captureError = String(error) }
      await writeFile(path.join(outDir, 'ui-report.json'), JSON.stringify(report, null, 2))
    }
  }
  const launch = async () => {
    const cleanEnv = { ...process.env, ...env, NODE_ENV: 'production', ORCA_BACKGROUND_LAUNCH: '1' }
    delete cleanEnv.ELECTRON_RUN_AS_NODE
    // No dev/E2E product launch switches, seeded store, fake IPC or injected Main authority.
    delete cleanEnv.ORCA_E2E_USER_DATA_DIR
    delete cleanEnv.ORCA_E2E_HEADLESS
    delete cleanEnv.ORCA_ISOLATED_NATIVE_BUILD
    app = await _electron.launch({ executablePath, args: [`--user-data-dir=${userDataDir}`, '--lang=en-US'], env: cleanEnv, timeout: 90000 })
    child = app.process()
    pid = child.pid
    report.pid = pid
    const main = await app.evaluate(({ app, BrowserWindow }) => ({
      packaged: app.isPackaged, userData: app.getPath('userData'), processId: process.pid,
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(), handle: window.getNativeWindowHandle().toString('hex')
      }))
    }))
    report.launcherPid = child.pid
    pid = main.processId
    report.pid = pid
    report.main = main
    if (process.platform !== 'win32' && main.processId !== child.pid) throw new Error('Installed Main PID differs from the retained owned ChildProcess')
    const normalizePath = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
    if (!main.packaged || normalizePath(main.userData) !== normalizePath(userDataDir)) {
      throw new Error('Installed app did not select the requested fresh ordinary user-data directory')
    }
    report.main = main
    ui = uiFactory(child, path.join(outDir, `native-${pid}`), { mainPid: pid, executablePath })
    page = await app.firstWindow({ timeout: 90000 })
    page.setDefaultTimeout(30000)
    page.on('console', (message) => { if (message.type() === 'error') report.rendererErrors = [...(report.rendererErrors ?? []), message.text()] })
    await page.waitForLoadState('domcontentloaded')
    report.mainAfterRendererReady = await app.evaluate(({ BrowserWindow }) => ({
      processId: process.pid,
      windows: BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(), handle: window.getNativeWindowHandle().toString('hex')
      }))
    }))
  }
  const dismissTour = async () => {
    for (let i = 0; i < 3; i++) {
      const dismiss = page.getByRole('button', { name: 'Dismiss tour', exact: true })
      if (!(await dismiss.isVisible().catch(() => false))) break
      await dismiss.click()
    }
  }
  const nativeAction = async (control, text, button) => {
    // Helper waits for the actual PID-owned native dialog and clicks its real control.
    const clicking = control.click({ timeout: 120000 })
    await ui.waitForDialog(pid, text)
    await ui.confirm(pid, text, button)
    await clicking
  }
  const projectPanel = () => page.getByRole('region', { name: 'Session native execution', exact: true })
  const bind = async () => {
    await nativeAction(projectPanel().locator('[data-native-authorize]'), 'Authorize local Project scope for 60 seconds', 'Authorize once')
  }
  const closeInstalled = async (label) => {
    if (!app) return
    const observation = { label, startedAt: new Date().toISOString(), method: 'standard Electron quit with normal renderer confirmation', forced: false }
    report.closeObservations = [...(report.closeObservations ?? []), observation]
    const exit = () => ui?.readExit ? ui.readExit(pid) : {
      pid, exited: child.exitCode !== null || child.signalCode !== null,
      exitCode: child.exitCode, signalCode: child.signalCode
    }
    if (exit().exited) { observation.mainExit = exit(); app = undefined; return observation.mainExit }
    if (ui?.cancelOwnedDialogs) observation.cancelledDialogs = ui.cancelOwnedDialogs(pid)
    await observeGracefulQuit({
      observation, readExit: exit,
      requestQuit: () => app.evaluate(({ app }) => { setTimeout(() => app.quit(), 0) }),
      probeRenderer: async () => {
        const confirmation = page?.getByRole('dialog', { name: 'Close Window?', exact: true })
        if (confirmation && await confirmation.isVisible()) {
          await confirmation.getByRole('button', { name: 'Close', exact: true }).click({ timeout: 400 })
          observation.rendererConfirmation = 'Clicked actual Close Window? / Close control'
        }
      }
    })
    observation.endedAt = new Date().toISOString()
    if (!observation.mainExit.exited) {
      observation.forced = true
      if (ui?.stopOwnedMain) observation.forcedCleanup = ui.stopOwnedMain(pid, observation.gracefulElapsedMs)
      else if (process.platform !== 'win32' && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      await Promise.race([app.close().catch(() => {}), delay(5000)])
      throw new Error('Normal installed quit did not complete within the bounded deadline')
    }
    await Promise.race([app.close().catch(() => {}), delay(5000)])
    app = undefined
    return observation.mainExit
  }
  try {
    await stage('installed-launch', launch)
    await stage('normal-onboarding-and-blank-default', async () => {
      const overlay = page.locator('[data-onboarding-overlay]')
      await expect(overlay).toBeVisible({ timeout: 60000 })
      const danger = overlay.getByRole('checkbox', { name: 'Yolo / Dangerously skip permissions', exact: true })
      if (await danger.isVisible().catch(() => false)) await danger.uncheck()
      await overlay.locator('footer').getByRole('button', { name: 'Skip to project setup', exact: true }).click()
      await expect(page.getByRole('dialog', { name: 'Add a project', exact: true })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog', { name: 'Add a project', exact: true })).toHaveCount(0)
      await page.getByRole('button', { name: 'Settings', exact: true }).click()
      await page.getByRole('button', { name: 'Agents', exact: true }).click()
      const blank = page.getByRole('button', { name: 'No agent (blank terminal)', exact: true })
      await blank.click()
      await expect(blank).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('button', { name: 'Back to app', exact: true }).click()
    })
    await stage('native-folder-registration', async () => {
      await page.locator('[data-sidebar-header-actions]').getByRole('button', { name: 'Add project', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Add a project', exact: true })
      await expect(dialog).toBeVisible()
      // Native selection may consume its 90s deadline before Electron acknowledges the click.
      const browsing = dialog.getByRole('button', { name: /^Browse folder/ }).click({ timeout: 120000 })
      await ui.waitForDialog(pid, 'Select Folder')
      await ui.chooseDirectory(pid, repoPath)
      await browsing
      await expect(dialog).toHaveCount(0, { timeout: 60000 })
    })
    await stage('normal-workspace-activation', async () => {
      await dismissTour()
      // Clean profile with exactly one registered local repository has its main worktree card.
      const cards = page.locator('[data-worktree-card-surface="true"]')
      await expect(cards.first()).toBeVisible({ timeout: 60000 })
      report.workspaceCards = await cards.count()
      if (report.workspaceCards !== 1) throw new Error(`Expected exactly one local worktree card, observed ${report.workspaceCards}; refusing ambiguous activation`)
      await cards.first().click()
      await expect(page.locator('[data-worktree-card-active]').first()).toBeVisible({ timeout: 60000 })
      await dismissTour()
    })
    await stage('project-map-local-selection', async () => {
      await openProjectMap(page)
      const workspace = projectPanel().locator('[data-native-workspace-select]')
      await expect(workspace).toBeEnabled({ timeout: 60000 })
      await workspace.click()
      const choices = page.getByRole('option')
      await expect(choices.first()).toBeVisible()
      if (await choices.count() !== 1) throw new Error('Unexpected multiple workspace choices in single-repository acceptance profile')
      report.workspaceLabel = await choices.first().innerText()
      const normalizeRoot = (value) => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value)
      expect(normalizeRoot(report.workspaceLabel)).toBe(normalizeRoot(repoPath))
      await choices.first().click()
      await projectPanel().locator('[data-native-prompt]').fill(prompt)
    })
    await stage('native-project-authorization', bind)
    await stage('native-task-confirmation', async () => {
      await nativeAction(projectPanel().locator('[data-native-prepare]'), 'Run this read-only task with your configured Codex provider?', 'Confirm task')
      await expect(projectPanel().locator('[data-native-operation]')).toContainText('PREPARED')
      await expect(projectPanel().locator('[data-native-operation]')).toContainText(prompt)
    })
    await stage('cancel-prepared-before-submit', async () => {
      await projectPanel().locator('[data-native-revoke]').click()
      await expect(projectPanel().locator('[data-native-submit]')).toBeDisabled()
      await bind()
      await nativeAction(projectPanel().locator('[data-native-prepare]'), 'Run this read-only task with your configured Codex provider?', 'Confirm task')
      await expect(projectPanel().locator('[data-native-operation]')).toContainText('PREPARED')
    })
    await stage('installed-execute-and-saved-result', async () => {
      await projectPanel().locator('[data-native-submit]').click()
      await expect(projectPanel().locator('[data-native-read]')).toBeEnabled({ timeout: 55000 })
      report.liveChainText = await projectPanel().locator('[data-native-proof]').innerText().catch(() => null)
      // A completed owner's live proof may retire; require its immutable completion receipt below.
      await projectPanel().locator('[data-native-history]').click()
      await expect(projectPanel().locator('[data-native-attempt-select]')).not.toContainText('Read saved task history')
      await projectPanel().locator('[data-native-read-result]').click()
      const results = page.getByRole('region', { name: 'Task attempt result', exact: true })
      await expect(results).toContainText('Saved structured execution')
      await expect(results).toContainText('State: succeeded')
      await expect(results.locator('pre')).toContainText(expectedResult)
      report.savedResultText = await results.innerText()
      report.resultSha256 = await results.locator('dd').last().innerText()
    })
    await stage('close-and-reopen-installed-app', async () => {
      report.reopenMainExit = await closeInstalled('reopen')
      if (!report.reopenMainExit.exited) throw new Error('Actual installed Main exit was not observed before reopening')
      app = undefined
      await launch()
      await dismissTour()
      await openProjectMap(page)
      await expect(projectPanel().locator('[data-native-workspace-select]')).toBeEnabled({ timeout: 60000 })
    })
    await stage('reauthorize-and-reopen-saved-history', async () => {
      await bind()
      await projectPanel().locator('[data-native-history]').click()
      await expect(projectPanel().locator('[data-native-attempt-select]')).not.toContainText('Read saved task history')
      await projectPanel().locator('[data-native-read-result]').click()
      const results = page.getByRole('region', { name: 'Task attempt result', exact: true })
      await expect(results.locator('pre')).toContainText(expectedResult)
      expect(await results.locator('dd').last().innerText()).toBe(report.resultSha256)
      report.reopenedResultText = await results.innerText()
    })
    await stage('normal-ui-revocation', async () => {
      await projectPanel().locator('[data-native-revoke]').click()
      await expect(projectPanel().locator('[data-native-submit]')).toBeDisabled()
      await expect(page.getByRole('region', { name: 'Task attempt result', exact: true })).not.toContainText('Saved structured execution')
    })
    if (exerciseRunningCancellation) {
      await stage('cancel-observed-running-task', async () => {
        await projectPanel().locator('[data-native-prompt]').fill('Write 500 numbered short facts about arithmetic. Do not use tools.')
        await bind()
        await nativeAction(projectPanel().locator('[data-native-prepare]'), 'Run this read-only task with your configured Codex provider?', 'Confirm task')
        await projectPanel().locator('[data-native-submit]').click()
        let observed = false
        try {
          await page.waitForFunction(() => document.querySelector('[data-native-operation]')?.textContent?.includes('OBSERVING'), undefined, { polling: 50, timeout: 15000 })
          observed = true
        } catch {
          // Completion before observation does not prove a cancellation during execution.
        }
        await projectPanel().locator('[data-native-revoke]').click()
        await expect(projectPanel().locator('[data-native-submit]')).toBeDisabled()
        await expect(page.getByRole('region', { name: 'Task attempt result', exact: true })).not.toContainText('Saved structured execution')
        report.additionalScenarios.runningCancellation = observed
          ? { status: 'PASS', evidence: 'Normal Cancel / revoke after rendered OBSERVING; no result retained in current UI', limitation: 'Exact provider terminal timing and descendant exit require independent evidence; late result isolation is NOT_RUN' }
          : { status: 'NOT_RUN', reason: 'Task did not remain observably running before cancellation' }
      })
    }
    if (stopProvider) {
      await stage('real-provider-outage-cleanup', async () => {
        await projectPanel().locator('[data-native-prompt]').fill('Reply briefly with the word failure-probe.')
        await bind()
        await nativeAction(projectPanel().locator('[data-native-prepare]'), 'Run this read-only task with your configured Codex provider?', 'Confirm task')
        // This stops an actual runner-owned provider process, never substitutes a reply.
        await stopProvider()
        await projectPanel().locator('[data-native-submit]').click()
        await expect(projectPanel().locator('[data-native-read]')).toBeEnabled({ timeout: 55000 })
        const state = await projectPanel().locator('[data-native-operation]').innerText().catch(() => '')
        if (!/FAILED|QUARANTINED|EXPIRED|REVOKED/.test(state)) {
          // A trusted provider failed terminal may also be saved as a PROVEN failed result.
          await projectPanel().locator('[data-native-history]').click()
          await projectPanel().locator('[data-native-read-result]').click()
          await expect(page.getByRole('region', { name: 'Task attempt result', exact: true })).toContainText('State: failed')
        }
        await projectPanel().locator('[data-native-revoke]').click()
        await expect(projectPanel().locator('[data-native-submit]')).toBeDisabled()
        report.additionalScenarios.providerFailureCleanup = { status: /QUARANTINED|EXPIRED/.test(state) ? 'BLOCKED' : 'PASS', operationState: state, limitation: 'UI cleanup only; quarantine/expiry is not proven failure cleanup; OS descendant exit requires independent runner evidence' }
      })
    }
    report.status = 'PASS' 
  } catch (error) {
    report.status = /^Error: Native (AX|dialog)/.test(String(error)) ? 'BLOCKED' : 'FAIL'
    report.error = String(error?.stack ?? error)
    if (page && !page.isClosed() && report.stages.at(-1)?.name === 'project-map-local-selection') {
      try {
        report.executionPanelDiagnostics = await withinDeadline(
          () => page.evaluate(readExecutionPanelDiagnostics, { requestedPath: repoPath }),
          2000, 'Read-only execution panel diagnostics'
        )
      } catch {
        report.executionPanelDiagnostics = { status: 'UNVERIFIABLE', reason: 'DIAGNOSTIC_READ_FAILED_OR_TIMED_OUT' }
      }
    }
    if (ui && child?.exitCode === null) report.nativeWindowsOnFailure = await Promise.resolve().then(() => ui.list(pid)).catch((failure) => ({ error: String(failure) }))
  } finally {
    if (app) await closeInstalled('final').catch((error) => { report.closeError = String(error); report.status = 'BLOCKED' })
    if (ui?.readExit) {
      try { report.finalMainExit = ui.readExit(pid) } catch (error) { report.finalMainExit = { status: 'UNVERIFIABLE', error: String(error) } }
    }
    report.endedAt = new Date().toISOString()
    await writeFile(path.join(outDir, 'ui-report.json'), JSON.stringify(report, null, 2))
  }
  return report
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const helperPath = process.env.ACCEPTANCE_NATIVE_HELPER_MODULE
  if (!helperPath) throw new Error('ACCEPTANCE_NATIVE_HELPER_MODULE is required')
  const helper = await import(pathToFileURL(path.resolve(helperPath)).href)
  const report = await runAcceptance({ executablePath: process.env.ACCEPTANCE_EXE, repoPath: process.env.ACCEPTANCE_REPO, userDataDir: process.env.ACCEPTANCE_USER_DATA, outDir: process.env.ACCEPTANCE_OUTPUT, uiFactory: helper.createNativeDialogs ?? helper.default, sourceSha: process.env.ACCEPTANCE_SOURCE_SHA, exerciseRunningCancellation: process.env.ACCEPTANCE_RUNNING_CANCEL === '1', providerKind: process.env.ACCEPTANCE_PROVIDER_KIND ?? 'UNSPECIFIED' })
  console.log(JSON.stringify({ status: report.status, stages: report.stages.map(({ name, status }) => ({ name, status })) }))
  process.exitCode = report.status === 'PASS' ? 0 : 1
}
