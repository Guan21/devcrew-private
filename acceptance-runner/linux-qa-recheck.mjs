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
  run: '49825188625',
  attempt: '1',
  driver: '9bfb986db920211ecbb8e21b1daad0ded1398f64',
  product: 'f8b53bcc7baa19332bceb03d10ea632202b60289',
  tree: '0c5a087c734d3180dcc846dfae1e53e7b264ddc1',
  target: 'linux-x64-deb',
  sha256: '44388783776a10bd8ab90cada5e895ce419ded8b159e22d011bb236d4a440c50'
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
