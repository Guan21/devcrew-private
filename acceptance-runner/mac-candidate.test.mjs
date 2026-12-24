import assert from 'node:assert/strict'
import test from 'node:test'
import { localTransition } from './mac-candidate.mjs'

function fixture(arch = 'arm64') {
  const env = {
    ORCA_BUILD_COMMIT: 'a'.repeat(40),
    PRODUCT_TREE: 'b'.repeat(40),
    CANDIDATE_FROM: 'beta2',
    RUNNER_OS: 'macOS',
    RUNNER_ARCH: arch.toUpperCase(),
    TARGET: `macos-${arch}`,
    DEVCREW_INTERNAL_BETA: '1'
  }
  const product = {
    commit: env.ORCA_BUILD_COMMIT,
    tree: env.PRODUCT_TREE,
    dirty: false,
    appAsarSha256: 'd'.repeat(64)
  }
  const manifest = {
    commit: product.commit,
    tree: product.tree,
    product,
    platform: env.RUNNER_OS,
    architecture: env.RUNNER_ARCH,
    file: `devcrew-beta-1.4.197-beta.6-${env.TARGET}.dmg`,
    bytes: 1000,
    sha256: 'c'.repeat(64),
    signature: { status: 'AdHoc', verification: { exit: 0 }, details: 'private-string' }
  }
  return { env, manifest }
}

test('pin one public predecessor per Mac architecture and expose only the four identities', () => {
  for (const arch of ['arm64', 'x64']) {
    const { env, manifest } = fixture(arch)
    for (const id of [2, 4, 5]) {
      const plan = localTransition({ ...env, CANDIDATE_FROM: `beta${id}` }, manifest)
      assert.equal(plan.kind, 'candidate-upgrade')
      assert.equal(plan.ext, 'dmg')
      assert.deepEqual(plan.versions, [`1.4.197-beta.${id}`, '1.4.197-beta.6'])
      assert.equal(plan.alreadyMigrated, true)
      assert.deepEqual(plan.to, {
        commit: manifest.commit,
        tree: manifest.tree,
        installer: manifest.sha256,
        asar: manifest.product.appAsarSha256
      })
      assert(!JSON.stringify(plan).includes('private-string'))
    }
  }
})

test('reject unsupported mode, mixed build identity and synthetic-profile claims', () => {
  const { env, manifest } = fixture()
  for (const key of ['none', 'beta3', 'constructor', '__proto__', 'beta2 beta4', undefined]) {
    assert.throws(() => localTransition({ ...env, CANDIDATE_FROM: key }, manifest))
  }
  for (const key of Object.keys(env)) {
    assert.throws(() => localTransition({ ...env, [key]: 'invalid' }, manifest))
  }
  assert.throws(() => localTransition({ ...env, PROFILE_CONTROL: '1' }, manifest))
  for (const key of Object.keys(manifest)) {
    assert.throws(() => localTransition(env, { ...manifest, [key]: null }))
  }
  for (const key of Object.keys(manifest.product)) {
    assert.throws(() =>
      localTransition(env, { ...manifest, product: { ...manifest.product, [key]: null } })
    )
  }
  for (const file of [
    '../bad.dmg',
    'devcrew-beta-1.4.197-beta.4-macos-arm64.dmg',
    fixture('x64').manifest.file
  ]) {
    assert.throws(() => localTransition(env, { ...manifest, file }))
  }
  for (const patch of [
    { bytes: 0 },
    { sha256: 'a'.repeat(63) },
    { signature: { status: 'AdHoc', verification: { exit: 1 } } }
  ]) {
    assert.throws(() => localTransition(env, { ...manifest, ...patch }))
  }
})

test('stage only an identified local Windows build after the pinned public Beta 5', () => {
  const { env, manifest } = fixture('x64')
  Object.assign(env, { RUNNER_OS: 'Windows', TARGET: 'windows-x64', CANDIDATE_FROM: 'beta5' })
  Object.assign(manifest, {
    platform: 'Windows',
    file: 'devcrew-beta-1.4.197-beta.6-windows-x64.exe',
    signature: { Status: 'NotSigned' }
  })
  const plan = localTransition(env, manifest)
  assert.equal(plan.ext, 'exe')
  assert.deepEqual(plan.versions, ['1.4.197-beta.5', '1.4.197-beta.6'])
  assert.equal(plan.to.installer, manifest.sha256)
  assert.equal(plan.to.asar, manifest.product.appAsarSha256)
  assert.equal(plan.alreadyMigrated, true)
  for (const patch of [
    { CANDIDATE_FROM: 'beta4' },
    { RUNNER_ARCH: 'ARM64' },
    { TARGET: 'macos-x64' },
    { PROFILE_CONTROL: '1' },
    { PRODUCT_TREE: 'e'.repeat(40) }
  ]) {
    assert.throws(() => localTransition({ ...env, ...patch }, manifest))
  }
  for (const patch of [
    { signature: { Status: 'NotTrusted' } },
    { signature: { Status: 'NotSigned', status: 'Valid' } },
    { file: 'devcrew-beta-1.4.197-beta.5-windows-x64.exe' },
    { file: 'devcrew-beta-1.4.197-beta.6-windows-x64.dmg' }
  ]) {
    assert.throws(() => localTransition(env, { ...manifest, ...patch }))
  }
})
