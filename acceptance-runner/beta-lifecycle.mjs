import { candidateSampler } from './candidate-roles.mjs'
import { observeResidual } from './residual-observation.mjs'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { runProcess } from './run-process.mjs'

const exe = 'DevCrew Beta.exe'
const uninstaller = 'Uninstall DevCrew Beta.exe'
const stages = [
  'identity',
  'marker',
  'reinstall',
  'reinstalled',
  'uninstall',
  'removal',
  'retained'
]

function directory(path) {
  assert(isAbsolute(path) && lstatSync(path).isDirectory())
  assert.equal(realpathSync.native(path), path)
  return path
}

function file(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.nlink === 1 && stat.size > 0)
  assert.equal(realpathSync.native(path), path)
  return path
}

function read(path) {
  return JSON.parse(readFileSync(file(path), 'utf8'))
}

async function hash(path) {
  const digest = createHash('sha256')
  for await (const block of createReadStream(file(path))) {
    digest.update(block)
  }
  return digest.digest('hex')
}

export function requireRunner(env) {
  assert(process.platform === 'win32' && process.arch === 'x64')
  assert(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted')
  assert(env.GITHUB_EVENT_NAME === 'workflow_dispatch')
  assert(env.GITHUB_REPOSITORY === 'Guan21/devcrew-private')
  assert(env.RUNNER_OS === 'Windows' && env.RUNNER_ARCH === 'X64' && env.TARGET === 'windows-x64')
  assert(env.ORCA_BACKGROUND_LAUNCH === '1' && env.ORCA_DISPOSABLE_NATIVE_UI === '1')
  assert.equal(directory(env.GITHUB_WORKSPACE), realpathSync.native('.'))
  assert.equal(basename(directory(env.RUNNER_TEMP)), '_temp')
  assert.equal(
    realpathSync.native(join(env.GITHUB_WORKSPACE, 'v', 'acceptance-runner', 'beta-lifecycle.mjs')),
    realpathSync.native(process.argv[1])
  )
}

function source(env, report, product) {
  assert.equal(product.commit, env.ORCA_BUILD_COMMIT)
  assert.equal(product.tree, env.PRODUCT_TREE)
  assert.equal(product.dirty, false)
  assert.equal(product.appAsarSha256, report.appAsarSha256)
}

async function installedBytes(env, report, installed) {
  const resources = directory(join(directory(installed), 'resources'))
  source(env, report, read(join(resources, 'source-identity.json')))
  assert.equal(await hash(join(resources, 'app.asar')), report.appAsarSha256)
  return {
    executable: await hash(join(installed, exe)),
    uninstaller: await hash(join(installed, uninstaller))
  }
}

function removed(installed) {
  const stat = lstatSync(installed, { throwIfNoEntry: false })
  if (!stat) {
    return true
  }
  directory(installed)
  return readdirSync(installed).length === 0
}

function residual(installPath) {
  const names = new Set(readdirSync(directory(installPath)))
  const resources = join(installPath, 'resources')
  let archive = false
  if (names.has('resources') && lstatSync(resources).isDirectory()) {
    archive = readdirSync(directory(resources)).includes('app.asar')
  }
  return {
    executable: names.has(exe),
    uninstaller: names.has(uninstaller),
    archive,
    other: [...names].some(
      (name) => name !== exe && name !== uninstaller && (name !== 'resources' || !archive)
    )
  }
}

export async function sampleAfterRemoval(roles, pause = delay) {
  const start = performance.now()
  const samples = []
  for (const interval of [5000, 25000, 100000]) {
    await pause(interval)
    const record = await roles('afterRemoval')
    samples.push({ elapsedMs: Math.round(performance.now() - start), ...record })
  }
  return samples
}

export async function exerciseLifecycle(env, execute, timeoutMs = 60000) {
  const report = {
    schemaVersion: 1,
    status: 'FAIL',
    upgrade: 'NOT_RUN',
    errorCategory: null,
    stages: Object.fromEntries(stages.map((name) => [name, 'NOT_RUN']))
  }
  let step = 'identity'
  function passAndAdvance(next) {
    report.stages[step] = 'PASS'
    step = next
  }
  try {
    const temp = directory(env.RUNNER_TEMP)
    const workspace = directory(env.GITHUB_WORKSPACE)
    const installed = directory(join(temp, 'devcrew-installed-candidate'))
    const dist = directory(join(directory(join(workspace, 'p')), 'dist'))
    const manifest = read(join(dist, 'installer-identity.json'))
    const prior = read(join(temp, 'harness-installed.json'))
    for (const id of [env.ORCA_BUILD_COMMIT, env.PRODUCT_TREE, env.GITHUB_SHA]) {
      assert.match(id, /^[0-9a-f]{40}$/)
    }
    assert.match(env.GITHUB_RUN_ID, /^[1-9][0-9]{0,19}$/)
    assert.match(env.GITHUB_RUN_ATTEMPT, /^[1-9][0-9]{0,6}$/)
    assert.equal(prior.status, 'PASS_INSTALLED_FIXTURE')
    assert.equal(prior.stages.shutdown, 'PASS')
    assert.equal(prior.mainExit, 'PASS_MAIN_EXIT')
    assert.equal(prior.rootExit, 'PASS_ROOT_EXIT')
    assert.equal(prior.productSha, env.ORCA_BUILD_COMMIT)
    assert.equal(prior.productTree, env.PRODUCT_TREE)
    assert.equal(prior.harnessSha, env.GITHUB_SHA)
    assert.equal(prior.runId, env.GITHUB_RUN_ID)
    assert.equal(manifest.platform, 'Windows')
    assert.equal(manifest.architecture, 'X64')
    assert.equal(manifest.commit, prior.productSha)
    assert.equal(manifest.tree, prior.productTree)
    assert.match(manifest.file, /^devcrew[-.a-z0-9_]+\.exe$/i)
    assert.match(manifest.sha256, /^[a-f0-9]{64}$/)
    assert.match(prior.appAsarSha256, /^[a-f0-9]{64}$/)
    Object.assign(report, {
      productSha: prior.productSha,
      productTree: prior.productTree,
      harnessSha: prior.harnessSha,
      runId: prior.runId,
      runAttempt: env.GITHUB_RUN_ATTEMPT,
      installerSha256: manifest.sha256,
      appAsarSha256: prior.appAsarSha256
    })
    source(env, report, manifest.product)
    const installer = join(dist, manifest.file)
    assert.equal(lstatSync(file(installer)).size, manifest.bytes)
    assert.equal(await hash(installer), manifest.sha256)
    const initial = await installedBytes(env, report, installed)
    const packaged = directory(join(dist, 'win-unpacked'))
    assert.equal(await hash(join(packaged, exe)), initial.executable)
    report.executableSha256 = initial.executable
    report.uninstallerSha256 = initial.uninstaller
    passAndAdvance('marker')
    const profiles = readdirSync(temp).filter((name) => /^harness-ui-[a-zA-Z0-9]{6}$/.test(name))
    assert.equal(profiles.length, 1)
    const profile = directory(join(temp, profiles[0]))
    const marker = join(profile, 'beta-lifecycle.marker')
    const token = randomBytes(32).toString('hex')
    writeFileSync(marker, token, { flag: 'wx' })
    const retained = () => assert(readFileSync(file(marker), 'utf8') === token)
    retained()
    const roles = candidateSampler(dist, join(installed, exe))
    const observe = async (stage) => {
      if (env.DEVCREW_MEASURE_RESIDUAL !== '1') {
        return
      }
      if (roles) {
        report.roles ??= {}
        report.roles[stage] = await roles(stage)
      }
      report.observations ??= {}
      report.observations[stage] = await observeResidual(
        dist,
        join(installed, exe),
        initial.executable,
        hash
      )
    }
    await observe('beforeReinstall')
    passAndAdvance('reinstall')
    assert.equal((await execute(installer, ['/S', `/D=${installed}`])).exitCode, 0)
    passAndAdvance('reinstalled')
    assert.equal(await hash(installer), manifest.sha256)
    assert.deepEqual(await installedBytes(env, report, installed), initial)
    retained()
    await observe('beforeUninstall')
    passAndAdvance('uninstall')
    const program = file(join(directory(installed), uninstaller))
    assert.equal((await execute(program, ['/S'])).exitCode, 0)
    passAndAdvance('removal')
    // NSIS can relaunch the uninstaller from a temporary copy.
    const deadline = Date.now() + timeoutMs
    try {
      while (!removed(installed)) {
        if (Date.now() >= deadline) {
          report.residual = residual(installed)
          throw new Error('Install tree still present')
        }
        await delay(500)
      }
      report.stages.removal = 'PASS'
    } catch {
      report.stages.removal = 'FAIL'
      report.errorCategory = 'removal'
    }
    await observe('afterRemoval')
    step = 'retained'
    retained()
    report.stages.retained = 'PASS'
    if (
      roles &&
      !report.errorCategory &&
      env.DEVCREW_MEASURE_RESIDUAL === '1' &&
      env.DEVCREW_DAEMON_FOLLOWUP === '1'
    ) {
      report.delayedRoles = await sampleAfterRemoval(roles)
    }
    if (!report.errorCategory) {
      report.status = 'PASS'
    }
  } catch {
    report.stages[step] = 'FAIL'
    report.errorCategory ??= step
  }
  return report
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const env = process.env
  requireRunner(env)
  const clean = Object.fromEntries(
    Object.entries(env).filter(
      ([key]) => !/^(GITHUB_|GH_|ACTIONS_|NODE_OPTIONS|ELECTRON_RUN_AS_NODE)/i.test(key)
    )
  )
  const report = await exerciseLifecycle(env, (program, args) =>
    runProcess(program, args, {
      env: clean,
      cwd: env.RUNNER_TEMP,
      timeoutMs: 180000
    })
  )
  writeFileSync(join(env.RUNNER_TEMP, 'beta-lifecycle.json'), JSON.stringify(report, null, 2), {
    flag: 'wx'
  })
  if (report.status !== 'PASS') {
    process.exitCode = 1
  }
}
