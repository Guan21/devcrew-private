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
