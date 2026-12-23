import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { exerciseLifecycle, requireRunner } from './beta-lifecycle.mjs'

const commit = '1'.repeat(40)
const tree = '2'.repeat(40)
const driver = '3'.repeat(40)
const digest = (text) => createHash('sha256').update(text).digest('hex')

function fixture(t) {
  const dir = mkdtempSync(join(import.meta.dirname, 'beta-lifecycle-test-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const temp = join(dir, '_temp')
  const workspace = join(dir, 'workspace')
  const dist = join(workspace, 'p', 'dist')
  const installed = join(temp, 'devcrew-installed-candidate')
  const resources = join(installed, 'resources')
  const profile = join(temp, 'harness-ui-MZa212')
  const installer = join(dist, 'devcrew-beta-windows-setup.exe')
  const app = join(installed, 'DevCrew Beta.exe')
  const uninstall = join(installed, 'Uninstall DevCrew Beta.exe')
  const asar = join(resources, 'app.asar')
  const product = { commit, tree, dirty: false, appAsarSha256: digest('archive') }
  const manifest = {
    commit,
    tree,
    platform: 'Windows',
    architecture: 'X64',
    file: 'devcrew-beta-windows-setup.exe',
    bytes: 9,
    sha256: digest('installer'),
    product
  }
  const env = {
    ORCA_BUILD_COMMIT: commit,
    PRODUCT_TREE: tree,
    GITHUB_SHA: driver,
    GITHUB_RUN_ID: '410',
    GITHUB_RUN_ATTEMPT: '1',
    RUNNER_TEMP: temp,
    GITHUB_WORKSPACE: workspace
  }
  const harness = {
    status: 'PASS_INSTALLED_FIXTURE',
    productSha: commit,
    productTree: tree,
    appAsarSha256: product.appAsarSha256,
    harnessSha: driver,
    runId: '410',
    mainExit: 'PASS_MAIN_EXIT',
    rootExit: 'PASS_ROOT_EXIT',
    stages: { shutdown: 'PASS' }
  }
  for (const folder of [resources, dist, profile]) {
    mkdirSync(folder, { recursive: true })
  }
  writeFileSync(installer, 'installer')
  mkdirSync(join(dist, 'win-unpacked'))
  writeFileSync(join(dist, 'win-unpacked', 'DevCrew Beta.exe'), 'app')
  writeFileSync(app, 'app')
  writeFileSync(uninstall, 'uninstall')
  writeFileSync(asar, 'archive')
  writeFileSync(join(resources, 'source-identity.json'), JSON.stringify(product))
  const calls = []
  async function run(change) {
    writeFileSync(join(temp, 'harness-installed.json'), JSON.stringify(harness))
    writeFileSync(join(dist, 'installer-identity.json'), JSON.stringify(manifest))
    return exerciseLifecycle(
      env,
      async (program, args) => {
        calls.push([program, args])
        if (change) {
          return change(calls.length)
        }
        if (program === uninstall) {
          renameSync(installed, join(temp, 'uninstalled'))
        }
        return { exitCode: 0 }
      },
      0
    )
  }
  return {
    dir,
    temp,
    profile,
    installed,
    installer,
    app,
    uninstall,
    asar,
    harness,
    manifest,
    calls,
    run
  }
}

test('local and self-hosted processes cannot start this check', () => {
  assert.throws(() => requireRunner({}))
  assert.throws(() => requireRunner({ ...process.env, RUNNER_ENVIRONMENT: 'self-hosted' }))
})

test('checks only the exact candidate and retains a marker outside it', async (t) => {
  const f = fixture(t)
  const result = await f.run()
  assert.equal(result.status, 'PASS')
  assert.equal(result.installerSha256, digest('installer'))
  assert.equal(result.appAsarSha256, digest('archive'))
  assert.deepEqual(f.calls, [
    [f.installer, ['/S', `/D=${f.installed}`]],
    [f.uninstall, ['/S']]
  ])
  const [marker] = readdirSync(f.profile)
  assert.equal(readFileSync(join(f.profile, marker), 'utf8').length, 64)
  assert(!JSON.stringify(result).includes(f.dir))
  assert.equal(result.upgrade, 'NOT_RUN')
})

for (const [issue, change] of Object.entries({
  'unverified shutdown': (f) => {
    f.harness.mainExit = 'UNVERIFIABLE'
  },
  'foreign run': (f) => {
    f.harness.runId = '411'
  },
  'untrusted source': (f) => {
    f.manifest.product.dirty = true
  },
  'untrusted installer path': (f) => {
    f.manifest.file = '../unrelated.exe'
  },
  'altered installer': (f) => writeFileSync(f.installer, 'tampered!'),
  'altered ASAR': (f) => writeFileSync(f.asar, 'new'),
  'wrong uninstaller': (f) => renameSync(f.uninstall, join(f.installed, 'Uninstall Orca.exe')),
  'redirected destination': (f) => {
    const redirected = join(f.temp, 'other')
    renameSync(f.installed, redirected)
    symlinkSync(redirected, f.installed, 'junction')
  }
})) {
  test(`rejects ${issue} before starting any command`, async (t) => {
    const f = fixture(t)
    change(f)
    assert.equal((await f.run()).status, 'FAIL')
    assert.equal(f.calls.length, 0)
  })
}

for (const field of ['installer', 'asar', 'app', 'uninstall', 'marker']) {
  test(`never uninstalls if reinstall changed the ${field}`, async (t) => {
    const f = fixture(t)
    const result = await f.run(() => {
      const file = field === 'marker' ? join(f.profile, readdirSync(f.profile)[0]) : f[field]
      writeFileSync(file, 'changed')
      return { exitCode: 0 }
    })
    assert.equal(result.status, 'FAIL')
    assert.equal(f.calls.length, 1)
  })
}

test('an uninstaller exit alone cannot establish removal', async (t) => {
  const f = fixture(t)
  const result = await f.run(() => ({ exitCode: 0 }))
  assert.equal(f.calls.length, 2)
  assert.equal(result.stages.removal, 'FAIL')
  assert.equal(result.stages.retained, 'PASS')
  assert.equal(result.residual.executable, true)
  assert.equal(result.residual.uninstaller, true)
  assert.equal(result.residual.archive, true)
  assert.equal(result.status, 'FAIL')
})

test('reinstall errors stop immediately and never echo process output', async (t) => {
  const f = fixture(t)
  const result = await f.run(() => {
    throw new Error('private-log')
  })
  assert.equal(result.status, 'FAIL')
  assert.equal(f.calls.length, 1)
  assert(!JSON.stringify(result).includes('private-log'))
})
test('checks the external marker after removal as well as before', async (t) => {
  const f = fixture(t)
  const result = await f.run((count) => {
    if (count === 2) {
      renameSync(f.installed, join(f.temp, 'uninstalled'))
      writeFileSync(join(f.profile, readdirSync(f.profile)[0]), 'changed')
    }
    return { exitCode: 0 }
  })
  assert.equal(result.status, 'FAIL')
  assert.equal(result.stages.retained, 'FAIL')
})

test('rejects an altered installed binary even if the ASAR is unchanged', async (t) => {
  const f = fixture(t)
  writeFileSync(f.app, 'changed')
  assert.equal((await f.run()).status, 'FAIL')
  assert.equal(f.calls.length, 0)
})

test('requires a rejected installer exit to leave the candidate alone', async (t) => {
  const f = fixture(t)
  const result = await f.run(() => ({ exitCode: 1 }))
  assert.equal(result.status, 'FAIL')
  assert.equal(result.stages.reinstall, 'FAIL')
  assert.equal(f.calls.length, 1)
})

test('reports only fixed residual categories even if the profile marker was also lost', async (t) => {
  const f = fixture(t)
  const r = await f.run((count) => {
    if (count === 2) {
      renameSync(f.installed, join(f.temp, 'gone'))
      mkdirSync(f.installed)
      writeFileSync(join(f.installed, 'example-private-name.txt'), 'private text')
      writeFileSync(join(f.profile, readdirSync(f.profile)[0]), 'changed')
    }
    return { exitCode: 0 }
  })
  assert.equal(r.errorCategory, 'removal')
  assert.equal(r.stages.retained, 'FAIL')
  assert.deepEqual(r.residual, {
    executable: false,
    uninstaller: false,
    archive: false,
    other: true
  })
  assert(!JSON.stringify(r).includes('private'))
})

test('delay samples across the initial adoption window without treating a gap as an exit', async () => {
  const { sampleAfterRemoval } = await import('./beta-lifecycle.mjs')
  const intervals = []
  const records = [
    { status: 'unavailable' },
    { status: 'observed', relocatedIdentity: 'not-observed' },
    { status: 'observed', relocatedIdentity: 'same' }
  ]
  const result = await sampleAfterRemoval(
    async (stage) => {
      assert.equal(stage, 'afterRemoval')
      return records.shift()
    },
    async (ms) => intervals.push(ms)
  )
  assert.deepEqual(intervals, [5000, 25000, 100000])
  assert.deepEqual(
    result.map((x) => x.relocatedIdentity),
    [undefined, 'not-observed', 'same']
  )
  assert.equal(result[0].status, 'unavailable')
})
