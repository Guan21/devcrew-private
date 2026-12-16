import assert from 'node:assert/strict'
import { confirmCommand } from './native-confirmation.mjs'
import { checkAccessDisplay, connectionStatus, desktopOutput, failureStage, guestDiagnostics, observeDiscovery, observeTeamPanel, checkProgress, checkSuspended, readTeamStatus, watchRenderer, checkRecentActivity, previewReview, canSendHandoff, checkIncomingHandoff } from './team-panel-observation.mjs'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, fstatSync, lstatSync, readFileSync, realpathSync, writeFileSync, writeSync } from 'node:fs'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'

const { env } = process
const exe = '/opt/DevCrew/orca-ide'
const profile = '/home/qa/devcrew-vm-profile'
const socketPath = '/tmp/devcrew-confirm.sock'
const hostAddress = '192.168.93.1'
const clientAddress = '192.168.93.2'
let app, child, page, expect, electron
let stage = 'ENVIRONMENT'
let observation
let rendererCause, diagnostics

async function bounded(work, ms) {
  let timer
  try {
    return await Promise.race([
      work(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Deadline')), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

const reader = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })[Symbol.asyncIterator]()
const output = desktopOutput(
  line => {
    assert(fstatSync(4).isFIFO())
    assert.equal(writeSync(4, line), line.length)
  },
  async () => (await bounded(() => reader.next(), 7000)).value
)

function checkSocket() {
  const info = lstatSync(socketPath)
  assert(info.isSocket() && info.uid === process.getuid() && (info.mode & 0o077) === 0)
}

async function guard() {
  assert(
    process.platform === 'linux' &&
      process.arch === 'x64' &&
      process.getuid() === 1000 &&
      process.geteuid() === 1000
  )
  assert(env.EXE === exe && realpathSync(exe) === exe && lstatSync(exe).isFile())
  assert(
    env.HOME === '/home/qa' &&
      env.DISPLAY === ':99' &&
      env.XDG_SESSION_TYPE === 'x11' &&
      env.DBUS_SESSION_BUS_ADDRESS
  )
  assert(env.ORCA_BACKGROUND_LAUNCH === '1' && ['1', '2'].includes(env.VMNODE))
  assert(env.VMIP === (env.VMNODE === '1' ? hostAddress : clientAddress))
  assert(
    realpathSync(process.argv[1]) === '/opt/probe/desktop-guest.mjs' &&
      realpathSync(process.execPath) === '/opt/probe/node'
  )
  assert(!lstatSync(profile, { throwIfNoEntry: false }))
  checkSocket()
  stage = 'INSTALLED_SOURCE'
  const resources = '/opt/DevCrew/resources'
  const identity = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
  assert.equal(readFileSync(join(resources, 'package-type'), 'utf8').trim(), 'deb')
  assert.equal(identity.commit, env.PRODUCT_SHA ?? '06c91501ec38d6b03b98c40353913bd2a4f35753')
  assert.equal(identity.tree, env.PRODUCT_TREE ?? '7b59b3f6e3129e6120d3bce865588262ae291279')
  assert.equal(identity.dirty, false)
  const hash = createHash('sha256')
  for await (const block of createReadStream(join(resources, 'app.asar'))) {
    hash.update(block)
  }
  assert.equal(hash.digest('hex'), identity.appAsarSha256)
  stage = 'PLAYWRIGHT'
  const playwright = await import('@playwright/test')
  expect = playwright.expect
  electron = playwright._electron
}

async function hidden(context = 'OBSERVE_WINDOW') {
  stage = context
  if (child.exitCode !== null || child.signalCode !== null) {
    stage = 'APP_EXITED'
    throw new Error('Installed process ended before inspection')
  }
  const checked = await app.evaluate(({ app, BrowserWindow, safeStorage }) => {
    const windows = BrowserWindow.getAllWindows()
    return {
      pid: process.pid,
      renderer: windows.map((win) => win.webContents.getOSProcessId()),
      exe: app.getPath('exe'),
      profile: app.getPath('userData'),
      hidden:
        app.isPackaged &&
        !app.commandLine.hasSwitch('no-sandbox') &&
        !app.commandLine.hasSwitch('disable-setuid-sandbox') &&
        windows.length > 0 &&
        windows.every((win) => {
          const prefs = win.webContents.getLastWebPreferences()
          return (
            !win.isVisible() &&
            prefs.sandbox === true &&
            prefs.contextIsolation === true &&
            prefs.nodeIntegration === false
          )
        }),
      keyring:
        safeStorage.isEncryptionAvailable() &&
        safeStorage.getSelectedStorageBackend() === 'gnome_libsecret'
    }
  })
  stage = 'WINDOW_IDENTITY'
  assert(checked.pid === child.pid && checked.exe === exe && checked.profile === profile)
  stage = 'WINDOW_SECURITY'
  assert(checked.hidden)
  // Observe effective isolation independently of the optional SUID fallback.
  stage = 'RENDERER_SANDBOX'
  for (const pid of checked.renderer) {
    assert(Number.isSafeInteger(pid) && pid > 1 && pid !== child.pid)
    const status = readFileSync(`/proc/${pid}/status`, 'utf8')
    assert.match(status, /^Seccomp:\s*2$/m)
    assert.match(status, /^NoNewPrivs:\s*1$/m)
    assert.match(status, /^NSpid:[ \t]+\d+[ \t]+\d+/m)
  }
  if (!checked.keyring) {
    stage = 'KEYRING'
    throw new Error('Secure storage unavailable')
  }
}

const role = (owner, kind, name) => owner.getByRole(kind, { name, exact: true })
const panel = () => role(page, 'tabpanel', 'Team')
const invoke = (action) =>
  page.evaluate((input) => {
    const api = window.api?.projectSource?.lanTeam
    if (typeof api?.command !== 'function') {throw new Error('LAN_BRIDGE_MISSING')}
    return api.command(input)
  }, action)
const status = () => readTeamStatus(invoke, delay)

async function launch(fresh) {
  stage = 'LAUNCH'
  const clean = { ...env, NODE_ENV: 'production', ORCA_BACKGROUND_LAUNCH: '1' }
  for (const key of Object.keys(clean)) {
    if (
      /^(ORCA_E2E|ORCA_DEV_|ORCA_ISOLATED_NATIVE_BUILD|ELECTRON_RUN_AS_NODE|ELECTRON_DISABLE_SANDBOX|NODE_OPTIONS|GITHUB_|GH_TOKEN|ACTIONS_|DEBUG)/i.test(
        key
      )
    ) {
      delete clean[key]
    }
  }
  app = await electron.launch({
    executablePath: env.EXE,
    chromiumSandbox: true,
    args: [
      `--user-data-dir=${profile}`,
      '--lang=en-US',
      '--ozone-platform=x11',
      '--password-store=gnome-libsecret'
    ],
    env: clean,
    timeout: 120000
  })
  child = app.process()
  stage = 'LAUNCH_BINDING'
  assert.equal(child.spawnfile, exe)
  assert.deepEqual(child.spawnargs, [
    exe,
    '--inspect=0',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    '--lang=en-US',
    '--ozone-platform=x11',
    '--password-store=gnome-libsecret'
  ])
  stage = 'WINDOW'
  page = await app.firstWindow({ timeout: 150000 })
  await diagnostics.attach(app, page)
  stage = 'DOM_READY'
  page.setDefaultTimeout(45000)
  await page.waitForLoadState('domcontentloaded', { timeout: 120000 })
  await hidden()
  rendererCause = watchRenderer(page)
  stage = 'PRELOAD'
  assert(
    await page.evaluate(
      () =>
        window === window.top &&
        location.protocol === 'file:' &&
        typeof window.api?.projectSource?.lanTeam?.command === 'function'
    )
  )
  if (fresh) {
    stage = 'ONBOARDING'
    const overlay = page.locator('[data-onboarding-overlay]')
    await expect(overlay).toBeVisible({ timeout: 45000 })
    const danger = role(overlay, 'checkbox', 'Yolo / Dangerously skip permissions')
    if (await danger.isVisible()) {
      await danger.uncheck()
    }
    await role(overlay.locator('footer'), 'button', 'Skip to project setup').click()
    const add = role(page, 'dialog', 'Add a project')
    await expect(add).toBeVisible({ timeout: 20000 })
    await page.keyboard.press('Escape')
    await expect(add).toHaveCount(0)
  }
  stage = 'MAP'
  const promotion = role(page, 'dialog', 'Let agents drive DevCrew with the DevCrew CLI')
  await page.addLocatorHandler(promotion, async (dialog) => role(dialog, 'button', 'Close').click())
  for (const name of [/^Jump to a worktree with(?: .+)?$/, /^Dictate into any pane$/]) {
    const tip = page.getByRole('dialog', { name })
    await page.addLocatorHandler(tip, (dialog) => role(dialog, 'button', 'Close').click())
  }
  await page.addLocatorHandler(role(page, 'button', 'Dismiss tour'), async (button) =>
    button.click()
  )
  const open = role(page, 'button', 'Project Map')
  const tabs = role(page, 'tablist', 'Work mode')
  if (!fresh) {
    const add = role(page, 'dialog', 'Add a project')
    await page.addLocatorHandler(add, async () => page.keyboard.press('Escape'))
  }
  stage = 'MAP_ENTRY'
  await expect(open.or(tabs).filter({ visible: true }).first()).toBeVisible({ timeout: 60000 })
  if (!(await tabs.isVisible())) {
    stage = 'MAP_OPEN'
    await open.click({ timeout: 15000 })
  }
  stage = 'MAP_TABS'
  await expect(tabs).toBeVisible({ timeout: 30000 })
  stage = 'MAP_PERSONAL_TAB'
  const personalTab = role(tabs, 'tab', 'Personal')
  await expect(personalTab).toBeVisible({ timeout: 20000 })
  stage = 'MAP_PERSONAL_SELECTED'
  await expect(personalTab).toHaveAttribute('aria-selected', 'true', { timeout: 15000 })
  stage = 'MAP_PANEL'
  await expect(role(page, 'tabpanel', 'Personal')).toBeVisible({ timeout: 15000 })
  stage = 'LAN_TAB'
  await role(tabs, 'tab', 'Team').click()
  await expect(panel()).toBeVisible({ timeout: 10000 })
  const cdp = await page.context().newCDPSession(page)
  try {
    const metrics = await cdp.send('Page.getLayoutMetrics')
    assert(metrics.cssLayoutViewport.clientWidth > 0 && metrics.cssLayoutViewport.clientHeight > 0)
  } finally {
    await cdp.detach()
  }
  await hidden()
  if (fresh) {
    stage = 'IDLE'
    await expect(role(panel(), 'heading', 'Create a team')).toBeVisible({ timeout: 15000 })
    await expect(role(panel(), 'heading', 'Join a team')).toBeVisible()
    const initial = await status()
    assert(
      initial.mode === 'idle' && !initial.error && isDeepStrictEqual(initial.addresses, [env.VMIP])
    )
    stage = 'ADAPTER_LABEL'
    assert.equal(initial.interfaceNames?.[env.VMIP], 'eth0')
    const picker = role(panel(), 'combobox', 'LAN address')
    await expect(picker).toContainText(`eth0 · ${env.VMIP}`)
    assert(
      !lstatSync(join(profile, 'profiles', 'local-default', 'lan-team'), { throwIfNoEntry: false })
    )
  }
}

async function adapterTransition() {
  assert.equal(env.VMNODE, '1')
  stage = 'ADAPTER_SINGLE'
  const name = panel().getByLabel('Team name', { exact: true })
  const create = role(panel(), 'button', 'Create team')
  const picker = role(panel(), 'combobox', 'LAN address')
  await name.fill('Isolated team')
  await expect(create).toBeEnabled()
  stage = 'ADAPTER_ADDED'
  writeFileSync('/run/user/1000/add-test-address', '', { flag: 'wx' })
  await expect
    .poll(async () => (await status()).addresses.toSorted(), { timeout: 10000 })
    .toEqual([hostAddress, '192.168.93.3'])
  await expect(create).toBeDisabled({ timeout: 10000 })
  await expect(
    panel().getByText('Choose the network shared with your team.', { exact: true })
  ).toBeVisible()
  stage = 'ADAPTER_PICK'
  await picker.click()
  await expect(role(page, 'option', 'eth0 · 192.168.93.3')).toBeVisible()
  await role(page, 'option', `eth0 · ${hostAddress}`).click()
  await expect(create).toBeEnabled()
  stage = 'ADAPTER_RESTORED'
  writeFileSync('/run/user/1000/drop-test-address', '', { flag: 'wx' })
  await expect
    .poll(async () => (await status()).addresses, { timeout: 10000 })
    .toEqual([hostAddress])
  await delay(1400)
  await expect(picker).toContainText(hostAddress)
  await expect(create).toBeEnabled()
  await name.fill('')
  assert(
    !lstatSync(join(profile, 'profiles', 'local-default', 'lan-team'), { throwIfNoEntry: false })
  )
  await hidden()
  return { selected: true }
}

async function visibleTasks(recovered = false) {
  const side = env.VMNODE === '1' ? 'HOST' : 'CLIENT'
  stage = `TASK_${side}_STATE`
  const state = await status()
  assert.equal(state.mode, side === 'HOST' ? 'hosting' : 'connected')
  assert.deepEqual(state.snapshot.tasks.map((task) => task.taskId).sort(), ['one', 'two'])
  stage = `TASK_${side}_PANEL`
  await expect(panel()).toBeVisible({ timeout: 5000 })
  if (recovered && side === 'CLIENT') {
    stage = 'MAP_RESUMED'
    await checkProgress(panel(), expect, '1 / 2')
    await role(panel(), 'tab', 'Task evidence').click()
  }
  const tasks = panel().locator('[aria-label="Project tasks"]')
  stage = `TASK_${side}_LIST`
  await expect(tasks).toBeVisible({ timeout: 20000 })
  stage = `TASK_${side}_ROWS`
  await expect(tasks.getByRole('button')).toHaveCount(2, { timeout: 5000 })
  await Promise.all(
    ['one', 'two'].map((id) => expect(tasks.getByText(id, { exact: true })).toBeVisible())
  )
  await hidden()
}

async function checkTeamViews(completed) {
  await visibleTasks(completed)
  const tabs = role(panel(), 'tablist', 'Project views')
  await expect(role(tabs, 'tab', 'Architecture')).toHaveCount(0)
  await expect(panel().locator('[data-harness-map]')).toHaveCount(0)
  stage = 'MAP_ACTIVITY'
  await role(tabs, 'tab', 'Activity').click()
  const activity = role(panel(), 'tabpanel', 'Activity')
  for (const id of ['one', 'two']) {
    await expect(role(activity, 'button', id)).toBeVisible()
  }
  stage = 'MAP_PROGRESS'
  await role(tabs, 'tab', 'Progress').click()
  const progress = role(panel(), 'tabpanel', 'Progress')
  await expect(progress.getByText(completed ? '1 / 2' : '0 / 2', { exact: true })).toBeVisible({ timeout: 12000 })
  stage = 'MAP_EVIDENCE'
  const id = completed ? 'two' : 'one'
  await role(progress, 'button', id).click()
  const evidence = role(panel(), 'tabpanel', 'Task evidence')
  await expect(role(evidence, 'heading', id)).toBeVisible()
  stage = 'MAP_HISTORY'
  await checkRecentActivity(evidence, expect, completed
    ? ['Task completed', 'Task started']
    : ['Review completed', 'Review requested', 'Task started'])
  const task = (await status()).snapshot.tasks.find((row) => row.taskId === id)
  assert.equal(task.lifecycle, completed ? 'completed' : 'started')
  assert(task.evidenceRefs.length >= 2)
  for (const ref of task.evidenceRefs) {
    await expect(evidence.getByText(ref, { exact: true })).toHaveCount(1)
  }
  await hidden()
}

async function modeReturn() {
  stage = 'MODE_PERSONAL'
  assert.equal(env.VMNODE, '2')
  const before = await status()
  assert.equal(before.mode, 'connected')
  assert.equal(before.role, 'reviewer')
  const tabs = role(page, 'tablist', 'Work mode')
  await role(tabs, 'tab', 'Personal').click()
  await expect(role(page, 'tabpanel', 'Personal')).toBeVisible()
  await expect(panel()).toHaveCount(0)
  await expect(page.locator('[aria-label="Project tasks"]')).toHaveCount(0)
  await delay(1300)
  stage = 'MODE_TEAM'
  await role(tabs, 'tab', 'Team').click()
  await visibleTasks()
  const after = await status()
  assert.equal(after.mode, 'connected')
  assert.equal(after.deviceId, before.deviceId)
  assert.equal(after.role, before.role)
  assert.deepEqual(after.snapshot, before.snapshot)
  assert.deepEqual(after.reviews, before.reviews)
  return { restored: true }
}

async function closeApplication() {
  assert(app && child && child.exitCode === null && child.signalCode === null)
  const done = once(child, 'exit')
  await Promise.all([app.close(), done])
  assert(child.exitCode === 0 && child.signalCode === null)
  app = child = page = undefined
}

async function restart() {
  stage = 'RESTART'
  assert.equal(env.VMNODE, '2')
  const before = await status()
  assert(
    before.mode === 'connected' && before.role === 'reviewer' && before.snapshot?.tasks.length === 2
  )
  await visibleTasks()
  stage = 'RESTART_QUIT'
  await bounded(closeApplication, 30000)
  await launch(false)
  stage = 'RESTART_STATE'
  await expect
    .poll(
      async () => {
        const after = await status()
        return (
          after.mode === 'connected' &&
          after.deviceId === before.deviceId &&
          after.role === before.role &&
          isDeepStrictEqual(after.snapshot, before.snapshot) &&
          isDeepStrictEqual(after.reviews, before.reviews)
        )
      },
      { timeout: 20000 }
    )
    .toBe(true)
  await visibleTasks()
  stage = 'MAP_BEFORE_PAUSE'
  await role(panel(), 'tab', 'Progress').click()
  await checkProgress(panel(), expect, '0 / 2')
  await hidden()
  return { restarted: true }
}

function permitted(action) {
  if (env.VMNODE === '1') {
    if (action.type === 'host') {
      return ['Isolated team', 'Second team'].includes(action.name) && action.address === hostAddress
    }
    if (action.type === 'park' || action.type === 'select') {
      return (
        Object.keys(action).length === 2 &&
        typeof action.teamId === 'string' &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(action.teamId)
      )
    }
    if (['invite', 'stop', 'resume', 'remove'].includes(action.type)) {
      return true
    }
    if (action.type === 'approve') {
      return action.role === 'member'
    }
    if (action.type === 'role') {
      return action.role === 'reviewer'
    }
  } else {
    if (action.type === 'join') {
      if (action.deviceName !== 'Test client' || !/^DCT1\.[\w-]{32,1024}$/.test(action.invite)) {
        return false
      }
      const { offer } = JSON.parse(
        Buffer.from(action.invite.slice(5), 'base64url').toString('utf8')
      )
      return offer.name === 'Isolated team' && offer.address === hostAddress
    }
    if (action.type === 'discover' || action.type === 'resume') {
      return true
    }
    if (action.type === 'publish' && action.taskId === 'forbidden') {
      return action.action === 'task.started'
    }
  }
  return (
    action.type === 'publish' &&
    ['one', 'two', 'blocked'].includes(action.taskId) &&
    ['task.started', 'task.completed', 'review.requested', 'review.completed'].includes(
      action.action
    )
  )
}

async function command(action) {
  if (action.type === 'checkAccess') {
    stage = 'MAP_ACCESS'
    assert(env.VMNODE === '1' && typeof action.revoked === 'boolean')
    await checkAccessDisplay(panel(), expect, await status(), action.revoked)
    await hidden()
    return { visible: true }
  }
  if (action.type === 'showHandoff' || action.type === 'handoffCleared') {
    stage = 'MAP_HANDOFF'
    assert(env.VMNODE === '2' && Array.isArray(action.refs) && action.refs.length === 2)
    const cleared = action.type === 'handoffCleared'
    await checkIncomingHandoff(panel(), expect, action.refs, cleared)
    await hidden()
    return { visible: !cleared }
  }
  if (action.type === 'previewReview') {
    assert.equal(env.VMNODE, '2')
    stage = 'MAP_PREVIEW'
    await previewReview(panel(),expect)
    await hidden()
    return {previewed:true}
  }
  if (action.type === 'mapSuspended') {
    assert.equal(env.VMNODE, '2')
    stage = 'TASK_CLIENT_PANEL'
    await expect(panel()).toBeVisible({ timeout: 5000 })
    stage = 'MAP_SUSPENDED'
    await checkSuspended(panel(), expect)
    await hidden()
    return { cleared: true }
  }
  if (action.type === 'modeReturn') {
    return modeReturn()
  }
  if (action.type === 'adapterTransition') {
    return adapterTransition()
  }
  if (action.type === 'status') {
    stage = 'STATUS'
    return action.view === 'connection' ? connectionStatus(await status()) : status()
  }
  if (action.type === 'map') {
    await checkTeamViews(action.completed === true)
    return { visible: true }
  }
  stage = 'COMMAND'
  if (action.type === 'handoff') {
    assert(env.VMNODE === '1' && canSendHandoff(action, await status()))
  } else {
    assert(permitted(action))
  }
  await hidden('BEFORE_NATIVE_WINDOW')
  if (action.type === 'discover') {
    stage = 'DISCOVERY_READY'
    await expect(role(panel(), 'heading', 'Join a team')).toBeVisible({ timeout: 15000 })
    await expect(role(panel(), 'button', 'Scan LAN')).toBeEnabled({ timeout: 15000 })
  }
  stage = 'DIALOG_SOCKET'
  checkSocket()
  const socket = createConnection(socketPath)
  try {
    await once(socket, 'connect')
    let ipcCause
    const call = (input) => invoke(input).catch((error) => {
      ipcCause = rendererCause(error)
      throw error
    })
    const state = await confirmCommand(socket, child, exe, action, call, (phase, live) => {
      stage = phase
      observation = phase === 'DIALOG_IPC' ? ipcCause : live
    })
    stage = 'ACTION'
    await hidden('AFTER_NATIVE_WINDOW')
    return state
  } finally {
    socket.destroy()
  }
}

async function run() {
  await guard()
  diagnostics = guestDiagnostics(() => stage, bounded)
  await bounded(() => launch(true), 440000)
  stage = 'INPUT'
  await output({ ready: true })
  for await (const line of reader) {
    assert(line.length <= 8192)
    const action = JSON.parse(line)
    if (action.type === 'quit') {
      stage = 'QUIT'
      await bounded(closeApplication, 30000)
      await output({ stopped: true })
      return
    }
    const result =
      action.type === 'restart'
        ? await bounded(restart, 210000)
        : await bounded(
            () => command(action),
            ['adapterTransition', 'modeReturn'].includes(action.type)
              ? 75000
              : action.type === 'map'
                ? 80000
                : 65000
          )
    stage = 'INPUT'
    await output(result)
  }
  throw new Error('Unexpected EOF')
}

try {
  await run()
  process.exit(0)
} catch (error) {
  const blocked = failureStage(stage, error, child, page, env.VMNODE, rendererCause)
  if (blocked === 'TASK_CLIENT_PANEL' || blocked === 'TASK_HOST_PANEL') {
    observation = await bounded(() => observeTeamPanel(page), 3000).catch(() => 'MAP_INSPECTION_FAILED')
  }
  if (blocked === 'DISCOVERY_READY') {
    observation = await bounded(() => observeDiscovery(page,rendererCause(error)), 3500).catch(() => 'MAP_INSPECTION_FAILED')
  }
  await output({ blocked, observation, ...(await diagnostics?.read()) })
  if (app && child) {
    await bounded(closeApplication, 7000).catch(() => {})
  }
  process.exit(1)
}
