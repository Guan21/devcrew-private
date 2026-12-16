import assert from 'node:assert/strict'
import { createPrivateKey } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { restore } from './linux-qa-transport.mjs'

// One immutable QA artifact. The producer of the encrypted archive is distinct from this test run.
const env = process.env
assert.equal(env.GITHUB_REPOSITORY, 'Guan21/devcrew-private')
assert.equal(env.GITHUB_REF, 'refs/heads/ci/phase2-team-continuity-20261216')
assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
assert.equal(env.VM_MODE, 'desktop')
assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
assert.equal(env.RUNNER_OS, 'Linux')
const identity = {
  run: '49815236598',
  attempt: '1',
  driver: 'f6a33f53a91b0d9b61398477a7eac0ad306be367',
  product: '36a02ad80259e95d4d3b7af0e87427bc6eaedb20',
  tree: 'dbf050e2460f4d2608baef577960b4dd68bf0b23',
  target: 'linux-x64-deb',
  sha256: '9fd9eea30a7fd777b28e13e3b62f5730c110a424874ccc1a1f4dcf909f89617c'
}
assert.equal(env.PRODUCT_SHA, identity.product)
assert.equal(env.PRODUCT_TREE, identity.tree)
const info = JSON.parse(readFileSync('envelope.json', 'utf8'))
assert.deepEqual(info.identity, identity)
const reply = readFileSync('response.txt', 'ascii')
assert(/^[a-zA-Z0-9_-]{512}$/.test(reply))
const key = createPrivateKey(readFileSync('qa-private.pem'))
assert.equal(key.asymmetricKeyType, 'rsa')
assert.equal(key.asymmetricKeyDetails.modulusLength, 3072)
await restore(
  'installer.bin',
  'desktop.deb',
  key,
  { ...info, wrapped: Buffer.from(reply, 'base64url').toString('base64') },
  identity
)
