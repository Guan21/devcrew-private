import assert from 'node:assert/strict'
import { createPrivateKey } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { restore } from './beta-transport.mjs'

const env = process.env
assert.equal(process.platform, 'win32')
assert.equal(process.arch, 'x64')
assert.equal(env.GITHUB_REPOSITORY, 'Guan21/devcrew-private')
assert.equal(env.GITHUB_REF, 'refs/heads/ci/devcrew-internal-beta-20261216')
assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(env.RUNNER_OS, 'Windows')
assert.equal(env.ORCA_BACKGROUND_LAUNCH, '1')
assert.equal(env.TARGET, 'windows-x64')
const identity = {
  run: '49972837811',
  attempt: '1',
  driver: 'd104e89bc29713d78f9e3137ce14feb51bca1499',
  product: 'bcd5676791bb1c52bc2209c1c7e04c7511756168',
  tree: '452e39a65f2436dafca7e70daa9ef83767ac2c43',
  target: 'windows-x64',
  sha256: 'bb197ba189ea5ed848ac175509db7ebf3e54713b7d5cef5ebd63adecd5c38eba'
}
assert.equal(env.ORCA_BUILD_COMMIT, identity.product)
assert.equal(env.PRODUCT_TREE, identity.tree)
const read = (name) => readFileSync(join(env.RUNNER_TEMP, name))
const info = JSON.parse(read('envelope.json').toString('utf8'))
assert.deepEqual(info.identity, identity)
const reply = read('response.txt').toString('ascii')
assert(/^[a-zA-Z0-9_-]{512}$/.test(reply))
const key = createPrivateKey(read('qa-private.pem'))
assert.equal(key.asymmetricKeyType, 'rsa')
assert.equal(key.asymmetricKeyDetails.modulusLength, 3072)
const dist = join(env.GITHUB_WORKSPACE, 'p', 'dist')
assert(!existsSync(dist))
mkdirSync(dist)
await restore(
  join(env.RUNNER_TEMP, 'installer.bin'),
  join(dist, 'devcrew-beta-1.4.197-beta.1-windows-x64.exe'),
  key,
  { ...info, wrapped: Buffer.from(reply, 'base64url').toString('base64') },
  identity
)
