import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bounded,
  inspectProfile,
  guard,
  candidate,
  checkSettings,
  checkInstalled,
  desktopScope,
  controlProfile,
  testMode
} from './beta-upgrade.mjs'

const runner = {
  GITHUB_REPOSITORY: 'Guan21/devcrew-private',
  GITHUB_REF: 'refs/heads/ci/devcrew-internal-beta-20261216',
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  RUNNER_ENVIRONMENT: 'github-hosted',
  GITHUB_ACTIONS: 'true',
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_DISPOSABLE_NATIVE_UI: '1',
  GITHUB_SHA: 'a'.repeat(40),
  GITHUB_RUN_ID: '50218413699',
  TARGET: 'windows-x64',
  RUNNER_OS: 'Windows',
  RUNNER_ARCH: 'X64'
}

test('requires an isolated hosted runner and a matching platform', () => {
  guard(runner, 'win32', 'x64')
  for (const key of Object.keys(runner)) {
    assert.throws(() => guard({ ...runner, [key]: '' }, 'win32', 'x64'))
  }
  for (const arch of ['x64', 'arm64']) {
    const mac = {
      ...runner,
      RUNNER_OS: 'macOS',
      RUNNER_ARCH: arch.toUpperCase(),
      TARGET: `macos-${arch}`
    }
    guard(mac, 'darwin', arch)
    assert.throws(() => guard(mac, 'win32', 'x64'))
  }
  assert.throws(() => guard(runner, 'linux', 'x64'))
})

test('limits the control to Mac and never counts it as a full upgrade', () => {
  assert.throws(() => testMode({ ...runner, PROFILE_CONTROL: '1' }))
  assert.throws(() => testMode({ ...runner, PROFILE_CONTROL: 'unexpected' }))
  const mode = testMode({ RUNNER_OS: 'macOS', PROFILE_CONTROL: '1' })
  assert.deepEqual(mode.versions, ['1.4.197-beta.2'])
  assert.equal(mode.kind, 'synthetic-profile')
  assert.equal(mode.checks.length, 7)
  assert.equal(testMode(runner).checks.length, 10)
  assert.equal(testMode(runner).kind, 'installed-upgrade')
  const profile = controlProfile('test')
  checkSettings(profile.settings, 'test', 'seed')
  assert.equal(Object.hasOwn(profile.settings, '_devcrewBrandDefaultsMigrated'), false)
})

test('times out a stalled renderer and preserves completed and rejected results', async () => {
  assert.equal(await bounded(async () => 42, 1000), 42)
  await assert.rejects(
    bounded(() => new Promise(() => {}), 20),
    /Probe timeout/
  )
  await assert.rejects(
    bounded(async () => {
      throw new Error('launch')
    }, 1000),
    /launch/
  )
})

test('distinguishes missing and unreadable settings and reports only fixed fields', (t) => {
  const dir = mkdtempSync(join(realpathSync.native(tmpdir()), 'mac-settings-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const index = join(dir, 'orca-profile-index.json')
  const personal = join(dir, 'profiles', 'local-default')
  mkdirSync(personal, { recursive: true })
  const file = join(personal, 'orca-data.json')
  // A copied legacy file can remain after the app starts using the indexed profile.
  writeFileSync(join(dir, 'orca-data.json'), JSON.stringify(controlProfile('custom')))
  assert.deepEqual(inspectProfile(dir, 'custom'), { state: 'missingIndex' })
  const info = {
    schemaVersion: 1,
    activeProfileId: 'local-default',
    profiles: [{ id: 'local-default', kind: 'local' }]
  }
  writeFileSync(index, JSON.stringify({ ...info, activeProfileId: 'other' }))
  assert.deepEqual(inspectProfile(dir, 'custom'), { state: 'unexpectedProfile' })
  writeFileSync(index, JSON.stringify(info))
  assert.deepEqual(inspectProfile(dir, 'custom'), { state: 'absent' })
  writeFileSync(file, '{')
  assert.deepEqual(inspectProfile(dir, 'custom'), { state: 'unreadable' })
  writeFileSync(file, '{}')
  assert.deepEqual(inspectProfile(dir, 'custom'), { state: 'missingSettings' })
  writeFileSync(file, JSON.stringify(controlProfile('custom')))
  assert.deepEqual(inspectProfile(dir, 'custom'), {
    state: 'readable',
    workspace: true,
    titlebar: true,
    mobileEnabled: true,
    migrationSaved: false
  })
  const updated = controlProfile('different')
  updated.settings._devcrewBrandDefaultsMigrated = true
  writeFileSync(file, JSON.stringify(updated))
  const observed = inspectProfile(dir, 'custom')
  assert.equal(observed.workspace, false)
  assert.equal(observed.migrationSaved, true)
})

test('pins separate public builds for all three platforms', () => {
  const hashes = new Set()
  for (const target of ['windows-x64', 'macos-x64', 'macos-arm64']) {
    for (const version of ['1.4.197-beta.1', '1.4.197-beta.2']) {
      const pin = candidate(target, version)
      for (const digest of [pin.asar, pin.installer]) {
        assert.match(digest, /^[a-f0-9]{64}$/)
        hashes.add(digest)
      }
      for (const id of [pin.commit, pin.tree]) {
        assert.match(id, /^[a-f0-9]{40}$/)
      }
    }
  }
  assert.equal(hashes.size, 12)
  assert.throws(() => candidate('windows-x64', 'unknown'))
  assert.throws(() => candidate('toString', '1.4.197-beta.2'))
})

test('verifies installed identity and actual ASAR bytes separately', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'upgrade-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const pin = {
    ...candidate('windows-x64', '1.4.197-beta.2'),
    asar: createHash('sha256').update('test').digest('hex')
  }
  const identity = { commit: pin.commit, tree: pin.tree, appAsarSha256: pin.asar, dirty: false }
  const write = (data) => writeFileSync(join(dir, 'source-identity.json'), JSON.stringify(data))
  writeFileSync(join(dir, 'app.asar'), 'test')
  for (const change of [
    { dirty: true },
    { commit: 'other' },
    { tree: 'other' },
    { appAsarSha256: 'other' }
  ]) {
    write({ ...identity, ...change })
    await assert.rejects(checkInstalled(dir, pin))
  }
  write(identity)
  await checkInstalled(dir, pin)
  writeFileSync(join(dir, 'app.asar'), 'different')
  await assert.rejects(checkInstalled(dir, pin))
})

test('checks a user-selected directory, a persisted switch and the one-time mobile migration', () => {
  const seed = { workspaceDir: 'test', showTitlebarAppName: false, showMobileButton: true }
  const migrated = { ...seed, showMobileButton: false }
  checkSettings(seed, 'test', 'seed')
  checkSettings(migrated, 'test', 'migrated')
  checkSettings(seed, 'test', 'reopen')
  assert.throws(() => checkSettings(seed, 'test', 'migrated'))
  assert.throws(() => checkSettings(migrated, 'test', 'reopen'))
  assert.throws(() => checkSettings(seed, 'changed', 'seed'))
  assert.throws(() => checkSettings({ ...seed, showTitlebarAppName: true }, 'test', 'reopen'))
})

test('Beta 2 to 4 preserves an already migrated profile and the restored mobile preference', () => {
  const env = { ...runner, UPGRADE_PAIR: 'beta2-beta4' }
  const full = testMode(env)
  assert.deepEqual(full.versions, ['1.4.197-beta.2', '1.4.197-beta.4'])
  assert.equal(full.alreadyMigrated, true)
  assert.equal(full.checks.length, 10)
  const mac = testMode({ ...env, RUNNER_OS: 'macOS', PROFILE_CONTROL: '1' })
  assert.deepEqual(mac.versions, ['1.4.197-beta.4'])
  assert.equal(mac.checks.length, 7)
  const data = controlProfile('custom', true).settings
  assert.equal(data._devcrewBrandDefaultsMigrated, true)
  checkSettings(data, 'custom', 'migrated', true)
  assert.throws(() =>
    checkSettings({ ...data, showMobileButton: false }, 'custom', 'migrated', true)
  )
  assert.throws(() => testMode({ ...runner, UPGRADE_PAIR: 'beta4-beta2' }))
  assert.deepEqual(testMode(runner).versions, ['1.4.197-beta.1', '1.4.197-beta.2'])
  assert.equal(testMode(runner).alreadyMigrated, false)
})

test('the fourth candidate pins all three installer and archive digests independently', () => {
  const hashes = new Set()
  for (const target of ['macos-x64', 'macos-arm64', 'windows-x64']) {
    const pin = candidate(target, '1.4.197-beta.4')
    assert.equal(pin.commit, '3b3bda5e7595cdf476827fa9e67b7a2f4689fda3')
    assert.equal(pin.tree, '6ad4a2ad72bea9f58f4908242dc817f9d42c04a9')
    for (const field of ['installer', 'asar']) {
      assert.match(pin[field], /^[a-f0-9]{64}$/)
      assert.notEqual(pin[field], candidate(target, '1.4.197-beta.2')[field])
      hashes.add(pin[field])
    }
  }
  assert.equal(hashes.size, 6)
  assert.throws(() => candidate('macos-x64', 'toString'))
})

test('the public Beta 4 to 5 upgrade preserves existing migration markers', () => {
  const mode = testMode({ ...runner, UPGRADE_PAIR: 'beta4-beta5' })
  assert.deepEqual(mode.versions, ['1.4.197-beta.4', '1.4.197-beta.5'])
  assert.equal(mode.alreadyMigrated, true)
  assert.equal(mode.kind, 'installed-upgrade')
  assert.equal(mode.checks.length, 10)
  assert.throws(() => testMode({ ...runner, UPGRADE_PAIR: 'beta5-beta4' }))
  const hashes = new Set()
  for (const target of ['windows-x64', 'macos-x64', 'macos-arm64']) {
    const pin = candidate(target, mode.current)
    assert.equal(pin.commit, 'e3e22d3a33958686e3d5fc03f800484f1a7367bb')
    assert.equal(pin.tree, '8c65efa55134bbbea2871fc1422c91eb2ccb2a9c')
    const previous = candidate(target, mode.old)
    assert.equal(previous.commit, '3b3bda5e7595cdf476827fa9e67b7a2f4689fda3')
    for (const digest of ['installer', 'asar']) {
      assert.match(pin[digest], /^[a-f0-9]{64}$/)
      assert.notEqual(pin[digest], previous[digest])
      hashes.add(pin[digest])
    }
  }
  assert.equal(hashes.size, 6)
})

test('candidate preload proof is read-only and fails with legacy or missing desktop bridges', () => {
  const unused = () => assert.fail('provider must not be called')
  const api = {
    projectSource: { lanTeam: { command: unused } },
    harnessControl: { request: unused },
    jira: { connect: unused },
    aiVault: { listSessions: unused },
    nativeChat: { readSession: unused },
    skills: { discover: unused }
  }
  const root = { api, location: { protocol: 'file:' } }
  root.top = root
  assert.deepEqual(desktopScope(root), {
    topLevelFile: true,
    team: true,
    harness: true,
    jira: true,
    aiVault: true,
    nativeChat: true,
    skills: true,
    remoteWorkspaceAbsent: true
  })
  for (const key of Object.keys(api)) {
    root.api = { ...api, [key]: undefined }
    assert(Object.values(desktopScope(root)).includes(false))
  }
  root.api = { ...api, remoteWorkspace: {} }
  assert.equal(desktopScope(root).remoteWorkspaceAbsent, false)
  assert.equal(desktopScope({ ...root, top: null }).topLevelFile, false)
  root.location.protocol = 'https:'
  assert.equal(desktopScope(root).topLevelFile, false)
})
