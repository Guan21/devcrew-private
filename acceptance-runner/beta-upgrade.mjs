import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { join, resolve, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { assertHidden } from './mac-preview.mjs'

const releases = JSON.parse(
  readFileSync(new URL('./upgrade-candidates.json', import.meta.url), 'utf8')
)
const pairs = {
  'beta1-beta2': ['1.4.197-beta.1', '1.4.197-beta.2'],
  'beta2-beta4': ['1.4.197-beta.2', '1.4.197-beta.4'],
  'beta4-beta5': ['1.4.197-beta.4', '1.4.197-beta.5']
}
const stages = [
  'source',
  'previous',
  'seed',
  'previousExit',
  'replacement',
  'migrated',
  'newExit',
  'reopen',
  'preserved',
  'finalExit'
]
const markerName = 'devcrew-upgrade-marker.txt'

export function candidate(target, version) {
  assert(Object.hasOwn(releases, target) && Object.hasOwn(releases[target], version))
  return releases[target][version]
}

export function checkSettings(data, workspace, phase, alreadyMigrated = false) {
  assert(['seed', 'migrated', 'reopen'].includes(phase))
  assert.equal(data.workspaceDir, workspace)
  assert.equal(data.showTitlebarAppName, false)
  assert.equal(data.showMobileButton, alreadyMigrated || phase !== 'migrated')
}

// Playwright serializes this function. Never call a provider or emit credential values.
export function desktopScope(root = window) {
  const api = root.api
  return {
    topLevelFile: root.top === root && root.location.protocol === 'file:',
    team: typeof api?.projectSource?.lanTeam?.command === 'function',
    harness: typeof api?.harnessControl?.request === 'function',
    jira: typeof api?.jira?.connect === 'function',
    aiVault: typeof api?.aiVault?.listSessions === 'function',
    nativeChat: typeof api?.nativeChat?.readSession === 'function',
    skills: typeof api?.skills?.discover === 'function',
    remoteWorkspaceAbsent: !!api && !Object.hasOwn(api, 'remoteWorkspace')
  }
}

export async function bounded(work, ms) {
  const controller = new AbortController()
  try {
    return await Promise.race([
      work(),
      delay(ms, null, { signal: controller.signal }).then(() => {
        throw new Error('Probe timeout')
      })
    ])
  } finally {
    controller.abort()
  }
}

export function inspectProfile(profile, work) {
  try {
    // Root-level orca-data.json is only the initial import, not the active store.
    const indexPath = join(profile, 'orca-profile-index.json')
    if (!existsSync(indexPath)) {
      return { state: 'missingIndex' }
    }
    const index = JSON.parse(readFileSync(indexPath, 'utf8'))
    if (
      index.schemaVersion !== 1 ||
      index.activeProfileId !== 'local-default' ||
      !Array.isArray(index.profiles) ||
      !index.profiles.some((p) => p.id === 'local-default' && p.kind === 'local')
    ) {
      return { state: 'unexpectedProfile' }
    }
    const file = join(profile, 'profiles', 'local-default', 'orca-data.json')
    if (!existsSync(file)) {
      return { state: 'absent' }
    }
    assert.equal(relative(file, realpathSync.native(file)), '')
    const { settings } = JSON.parse(readFileSync(file, 'utf8'))
    if (!settings || typeof settings !== 'object') {
      return { state: 'missingSettings' }
    }
    return {
      state: 'readable',
      workspace: settings.workspaceDir === work,
      titlebar: settings.showTitlebarAppName === false,
      mobileEnabled: settings.showMobileButton === true,
      migrationSaved: settings._devcrewBrandDefaultsMigrated === true
    }
  } catch {
    return { state: 'unreadable' }
  }
}

export function controlProfile(workspaceDir, alreadyMigrated = false) {
  return {
    schemaVersion: 1,
    repos: [],
    projects: [],
    folderWorkspaces: [],
    settings: {
      workspaceDir,
      showTitlebarAppName: false,
      showMobileButton: true,
      ...(alreadyMigrated ? { _devcrewBrandDefaultsMigrated: true } : {})
    },
    ui: {}
  }
}

export function testMode(env) {
  assert(['0', '1', undefined].includes(env.PROFILE_CONTROL))
  const control = env.PROFILE_CONTROL === '1'
  if (control) {
    assert.equal(env.RUNNER_OS, 'macOS')
  }
  const pair = env.UPGRADE_PAIR ?? 'beta1-beta2'
  assert(Object.hasOwn(pairs, pair))
  const [old, current] = pairs[pair]
  const transition = {
    old,
    current,
    alreadyMigrated: pair === 'beta2-beta4' || pair === 'beta4-beta5'
  }
  return control
    ? {
        ...transition,
        kind: 'synthetic-profile',
        versions: [current],
        checks: stages.filter((k) => !['previous', 'seed', 'previousExit'].includes(k))
      }
    : { ...transition, kind: 'installed-upgrade', versions: [old, current], checks: stages }
}

async function hash(file) {
  assert(lstatSync(file).isFile())
  const digest = createHash('sha256')
  for await (const part of createReadStream(file)) {
    digest.update(part)
  }
  return digest.digest('hex')
}

export async function checkInstalled(resources, expected) {
  const id = JSON.parse(readFileSync(join(resources, 'source-identity.json'), 'utf8'))
  assert.equal(id.dirty, false)
  assert.equal(id.commit, expected.commit)
  assert.equal(id.tree, expected.tree)
  assert.equal(id.appAsarSha256, expected.asar)
  assert.equal(await hash(join(resources, 'app.asar')), expected.asar)
}

export function guard(env, platform, arch) {
  assert.equal(env.GITHUB_REPOSITORY, 'Guan21/devcrew-private')
  assert.equal(env.GITHUB_REF, 'refs/heads/ci/devcrew-internal-beta-20261216')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.GITHUB_ACTIONS, 'true')
  assert.equal(env.ORCA_BACKGROUND_LAUNCH, '1')
  assert.equal(env.ORCA_DISPOSABLE_NATIVE_UI, '1')
  assert.match(env.GITHUB_SHA, /^[a-f0-9]{40}$/)
  assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]{7,18}$/)
  assert.equal(env.TARGET, platform === 'win32' ? 'windows-x64' : `macos-${arch}`)
  assert.equal(env.RUNNER_OS, platform === 'win32' ? 'Windows' : 'macOS')
  assert(
    platform === 'win32' ? arch === 'x64' : platform === 'darwin' && ['x64', 'arm64'].includes(arch)
  )
  assert.equal(env.RUNNER_ARCH, arch.toUpperCase())
  for (const version of testMode(env).versions) {
    candidate(env.TARGET, version)
  }
}

async function exercise(env, phase, mode = testMode(env)) {
  guard(env, process.platform, process.arch)
  const { old, current, alreadyMigrated } = mode
  const control = mode.kind === 'synthetic-profile'
  assert(!control || phase !== 'previous')
  assert(['previous', 'replacement', 'reopen'].includes(phase))
  const temp = realpathSync.native(env.RUNNER_TEMP)
  const root = join(temp, 'beta-transition')
  const work = join(root, 'user-workspace')
  const profile = join(root, 'profile')
  const installation = join(root, 'installed')
  const win = process.platform === 'win32'
  const target = env.TARGET
  const bundle = win ? installation : join(installation, 'DevCrew Beta.app', 'Contents')
  const resources = join(bundle, win ? 'resources' : 'Resources')
  const executablePath = win
    ? join(bundle, 'DevCrew Beta.exe')
    : join(bundle, 'MacOS', 'DevCrew Beta')
  const version = phase === 'previous' ? old : current
  const resultPath = join(root, 'upgrade.json')
  const identity = {
    kind: mode.kind,
    target,
    driver: env.GITHUB_SHA,
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    from: control ? null : candidate(target, old),
    to: mode.to ?? candidate(target, current)
  }
  const report =
    phase === 'previous' || (control && phase === 'replacement')
      ? { identity, status: 'FAIL', stages: Object.fromEntries(stages.map((k) => [k, 'NOT_RUN'])) }
      : JSON.parse(readFileSync(resultPath, 'utf8'))
  assert.deepEqual(report.identity, identity)
  const step = async (name, work) => {
    report.stages[name] = 'FAIL'
    report.errorCategory = name
    await bounded(work, 150000)
    report.stages[name] = 'PASS'
    report.errorCategory = null
  }
  const marker = join(work, markerName)
  const verifyMarker = async () =>
    assert.equal(await hash(marker), readFileSync(join(root, 'expected.sha256'), 'utf8'))
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !/^(GITHUB_|GH_|ACTIONS_|DEBUG|NODE_OPTIONS|ELECTRON_RUN_AS_NODE|ORCA_)/i.test(key)
    )
  )
  Object.assign(clean, {
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_USER_DATA_PATH: profile,
    NODE_ENV: 'production'
  })
  const req = createRequire(
    mode.kind === 'candidate-upgrade'
      ? resolve('p/package.json')
      : join(temp, 'probe', 'package.json')
  )
  let app
  let probe = 'prepare'
  try {
    if (phase === 'previous' || (control && phase === 'replacement')) {
      await step('source', async () => {
        for (const ver of mode.versions) {
          assert.equal(
            await hash(join(root, ver + (win ? '.exe' : '.dmg'))),
            (ver === current ? identity.to : identity.from).installer
          )
        }
        mkdirSync(profile)
        mkdirSync(work)
        if (control) {
          writeFileSync(
            join(profile, 'orca-data.json'),
            JSON.stringify(controlProfile(work, alreadyMigrated)),
            {
              flag: 'wx'
            }
          )
        }
        writeFileSync(marker, randomBytes(32), { flag: 'wx' })
        writeFileSync(join(root, 'expected.sha256'), await hash(marker), { flag: 'wx' })
      })
    }
    await step(phase, async () => {
      probe = 'verifyInstalled'
      assert(lstatSync(executablePath).isFile())
      assert.equal(relative(executablePath, realpathSync.native(executablePath)), '')
      await checkInstalled(resources, phase === 'previous' ? identity.from : identity.to)
      const { _electron } = req('@playwright/test')
      probe = 'electronLaunch'
      app = await _electron.launch({
        executablePath,
        args: [`--user-data-dir=${profile}`, '--lang=en-US'],
        env: clean,
        timeout: 75000
      })
      probe = 'firstWindow'
      const page = await app.firstWindow({ timeout: 60000 })
      probe = 'renderer'
      await page.waitForLoadState('domcontentloaded')
      probe = 'settingsBridge'
      report.renderer ??= {}
      report.renderer[phase] = {
        file: page.url().startsWith('file:'),
        windows: app.windows().length
      }
      probe = 'rendererEvaluation'
      report.renderer[phase].readyAtLoad = await bounded(
        () => page.evaluate(() => typeof window.api?.settings?.get === 'function'),
        45000
      )
      probe = 'settingsBridge'
      await page.waitForFunction(() => typeof window.api?.settings?.get === 'function', null, {
        polling: 250,
        timeout: 45000
      })
      probe = 'desktopIdentity'
      const proof = await app.evaluate(
        ({ app, BrowserWindow }, args) => {
          const windows = BrowserWindow.getAllWindows()
          return {
            hidden: windows.length > 0 && windows.every((w) => !w.isVisible()),
            sandboxed: windows.every((w) => {
              const p = w.webContents.getLastWebPreferences()
              return (
                p.sandbox === true && p.contextIsolation === true && p.nodeIntegration === false
              )
            }),
            identity: app.getName() === 'DevCrew Beta' && app.getVersion() === args.version,
            isolated: app.getPath('userData') === args.profile,
            packaged: app.isPackaged
          }
        },
        { profile, version }
      )
      assertHidden(proof)
      if (mode.kind === 'candidate-upgrade' && phase !== 'previous') {
        probe = 'desktopScope'
        report.desktopScope ??= {}
        const scope = await bounded(() => page.evaluate(desktopScope), 45000)
        report.desktopScope[phase] = scope
        assert(Object.values(scope).every((value) => value === true))
      }
    })
    probe = 'profile'
    const page = await app.firstWindow({ timeout: 15000 })
    const settings = () =>
      page.evaluate(async () => {
        const { workspaceDir, showTitlebarAppName, showMobileButton } =
          await window.api.settings.get()
        return { workspaceDir, showTitlebarAppName, showMobileButton }
      })
    if (phase === 'previous') {
      await step('seed', async () => {
        await page.evaluate(
          (dir) =>
            window.api.settings.set({
              workspaceDir: dir,
              showTitlebarAppName: false,
              showMobileButton: true
            }),
          work
        )
        checkSettings(await settings(), work, 'seed')
        await verifyMarker()
        probe = 'seedOnDisk'
        await bounded(async () => {
          for (let attempt = 0; attempt < 40; attempt++) {
            const disk = inspectProfile(profile, work)
            if (
              disk.workspace &&
              disk.titlebar &&
              disk.mobileEnabled &&
              disk.migrationSaved === alreadyMigrated
            ) {
              report.seedOnDisk = disk
              return
            }
            await delay(250)
          }
          throw new Error('Profile write timeout')
        }, 12000)
      })
    } else if (phase === 'replacement') {
      await step('migrated', async () => {
        checkSettings(await settings(), work, 'migrated', alreadyMigrated)
        const disk = inspectProfile(profile, work)
        assert.deepEqual(disk, {
          state: 'readable',
          workspace: true,
          titlebar: true,
          mobileEnabled: alreadyMigrated,
          migrationSaved: true
        })
        report.firstLoad = disk
        await verifyMarker()
        await page.evaluate(() => window.api.settings.set({ showMobileButton: true }))
        checkSettings(await settings(), work, 'reopen')
      })
    } else {
      await step('preserved', async () => {
        checkSettings(await settings(), work, 'reopen')
        await verifyMarker()
      })
    }
    if (
      (mode.kind === 'candidate-upgrade' || current === '1.4.197-beta.5') &&
      phase !== 'previous'
    ) {
      probe = 'responsiveAfterFallback'
      await delay(17000)
      await bounded(async () => {
        checkSettings(await settings(), work, 'reopen')
        await verifyMarker()
      }, 45000)
      report.responsiveAfterFallback ??= {}
      report.responsiveAfterFallback[phase] = true
    }
    await step(
      phase === 'previous' ? 'previousExit' : phase === 'replacement' ? 'newExit' : 'finalExit',
      async () => {
        const child = app.process()
        assert.equal(child.exitCode, null)
        const exit = once(child, 'exit', { signal: AbortSignal.timeout(45000) })
        const close = app.close().then(
          () => true,
          () => false
        )
        const [code, signal] = await exit
        assert.equal(code, 0)
        assert.equal(signal, null)
        report.closeReturned ??= {}
        report.closeReturned[phase] = await Promise.race([
          close,
          delay(5000, false, { ref: false })
        ])
        app = undefined
        await verifyMarker()
        if (phase === 'previous') {
          probe = 'afterPreviousExit'
          assert.deepEqual(inspectProfile(profile, work), report.seedOnDisk)
        } else {
          probe = 'afterUpgradeExit'
          report.saved ??= {}
          report.saved[phase] = inspectProfile(profile, work)
          assert.deepEqual(report.saved[phase], {
            state: 'readable',
            workspace: true,
            titlebar: true,
            mobileEnabled: true,
            migrationSaved: true
          })
        }
      }
    )
    if (phase === 'reopen') {
      assert(mode.checks.every((k) => report.stages[k] === 'PASS'))
      report.status = control ? 'PASS_PROFILE_CONTROL' : 'PASS'
    } else {
      report.status = 'PARTIAL'
    }
  } catch (error) {
    report.status = 'FAIL'
    report.diskObservation = inspectProfile(profile, work)
    report.markerIntact = await verifyMarker().then(
      () => true,
      () => false
    )
    report.failure = {
      probe,
      category: /timed out|timeout/i.test(String(error))
        ? 'timeout'
        : error instanceof assert.AssertionError
          ? 'assertion'
          : 'runtime',
      keychain: /SecKeychain|SecItemCopyMatching|keychain access/i.test(String(error))
    }
    process.exitCode = 1
  } finally {
    writeFileSync(resultPath, JSON.stringify(report, null, 2))
    if (app) {
      await Promise.race([app.close().catch(() => {}), delay(5000)])
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const phase = process.argv[2]
  if (phase?.startsWith('candidate-')) {
    guard(process.env, process.platform, process.arch)
    const { localCandidate } = await import('./mac-candidate.mjs')
    const action = phase.slice('candidate-'.length)
    const mode = localCandidate(process.env, action === 'plan')
    if (action === 'plan') {
      console.log(mode.old)
      console.log(mode.current)
    } else if (action === 'verify') {
      const root = join(realpathSync.native(process.env.RUNNER_TEMP), 'beta-transition')
      assert(!existsSync(join(root, 'profile')))
      const prior = candidate(process.env.TARGET, mode.old)
      assert.equal(await hash(join(root, `${mode.old}.${mode.ext}`)), prior.installer)
      assert.equal(await hash(join(root, `${mode.current}.${mode.ext}`)), mode.to.installer)
    } else {
      await exercise(process.env, action, { ...mode, checks: stages })
      process.exit(process.exitCode ?? 0)
    }
  } else if (phase === 'plan') {
    guard(process.env, process.platform, process.arch)
    const { old, current } = testMode(process.env)
    console.log(`PREVIOUS_VERSION=${old}`)
    console.log(`REPLACEMENT_VERSION=${current}`)
  } else if (phase === 'verify') {
    guard(process.env, process.platform, process.arch)
    const root = join(realpathSync.native(process.env.RUNNER_TEMP), 'beta-transition')
    assert(!existsSync(join(root, 'profile')))
    for (const version of testMode(process.env).versions) {
      const file = join(root, version + (process.platform === 'win32' ? '.exe' : '.dmg'))
      assert.equal(await hash(file), candidate(process.env.TARGET, version).installer)
    }
  } else {
    await exercise(process.env, phase)
    // The Windows terminal service can retain inherited Playwright pipes after launcher exit.
    process.exit(process.exitCode ?? 0)
  }
}
