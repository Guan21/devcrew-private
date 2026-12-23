import assert from 'node:assert/strict'
import { constants, copyFileSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

const previous = { beta2: '1.4.197-beta.2', beta4: '1.4.197-beta.4' }
const current = '1.4.197-beta.5'

export function localTransition(env, manifest) {
  assert(Object.hasOwn(previous, env.CANDIDATE_FROM))
  assert.equal(env.RUNNER_OS, 'macOS')
  assert(['macos-arm64', 'macos-x64'].includes(env.TARGET))
  assert.equal(env.RUNNER_ARCH, env.TARGET.slice(6).toUpperCase())
  assert.equal(env.DEVCREW_INTERNAL_BETA, '1')
  assert.equal(env.PROFILE_CONTROL ?? '0', '0')
  assert.equal(manifest.platform, env.RUNNER_OS)
  assert.equal(manifest.architecture, env.RUNNER_ARCH)
  assert.equal(manifest.file, `devcrew-beta-${current}-${env.TARGET}.dmg`)
  assert(Number.isSafeInteger(manifest.bytes) && manifest.bytes > 0)
  assert.match(env.ORCA_BUILD_COMMIT, /^[a-f0-9]{40}$/)
  assert.match(env.PRODUCT_TREE, /^[a-f0-9]{40}$/)
  assert.equal(manifest.commit, env.ORCA_BUILD_COMMIT)
  assert.equal(manifest.tree, env.PRODUCT_TREE)
  assert.equal(manifest.product.commit, manifest.commit)
  assert.equal(manifest.product.tree, manifest.tree)
  assert.equal(manifest.product.dirty, false)
  assert.match(manifest.sha256, /^[a-f0-9]{64}$/)
  assert.match(manifest.product.appAsarSha256, /^[a-f0-9]{64}$/)
  assert.equal(manifest.signature.status, 'AdHoc')
  assert.equal(manifest.signature.verification.exit, 0)
  const old = previous[env.CANDIDATE_FROM]
  return {
    kind: 'candidate-upgrade',
    old,
    current,
    alreadyMigrated: true,
    versions: [old, current],
    to: {
      commit: manifest.commit,
      tree: manifest.tree,
      installer: manifest.sha256,
      asar: manifest.product.appAsarSha256
    }
  }
}

export function localCandidate(env, stage) {
  assert.equal(process.platform, 'darwin')
  assert.equal(realpathSync.native(env.GITHUB_WORKSPACE), realpathSync.native('.'))
  const dist = resolve('p', 'dist')
  const file = join(dist, 'installer-identity.json')
  assert.equal(realpathSync.native(file), file)
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  const mode = localTransition(env, manifest)
  if (stage) {
    const dmg = join(dist, manifest.file)
    assert.equal(realpathSync.native(dmg), dmg)
    const stat = lstatSync(dmg)
    assert(stat.isFile() && stat.nlink === 1 && stat.size === manifest.bytes)
    const root = join(realpathSync.native(env.RUNNER_TEMP), 'beta-transition')
    assert.equal(realpathSync.native(root), root)
    copyFileSync(dmg, join(root, `${mode.current}.dmg`), constants.COPYFILE_EXCL)
  }
  return mode
}
