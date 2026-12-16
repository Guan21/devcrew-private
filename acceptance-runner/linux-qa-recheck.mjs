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
  run: '49790105292',
  attempt: '1',
  driver: '8f6c555f22d9e6fbde9d44fc66742408cdf339d8',
  product: '94533c071476e0569162066b74ce23db57ca9cdc',
  tree: '7f96311abc78eb78476412d42b0a655602c8f8cf',
  target: 'linux-x64-deb',
  sha256: '12e8735c5025f2ab52a92e023857bbe94d9a2bcccbcd9cf2a37ed80156a96c3b'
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
