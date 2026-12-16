import assert from 'node:assert/strict'
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPublicKey,
  privateDecrypt,
  publicEncrypt,
  randomBytes
} from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  lstatSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { pipeline } from 'node:stream/promises'
import { Writable } from 'node:stream'

const cipherName = 'aes-256-gcm'
const aad = (identity) => Buffer.from(JSON.stringify(identity))

export async function seal(source, output, publicKey, identity) {
  assert.equal(publicKey.asymmetricKeyType, 'rsa')
  assert(publicKey.asymmetricKeyDetails.modulusLength >= 3072)
  const iv = randomBytes(12)
  const key = randomBytes(32)
  const cipher = createCipheriv(cipherName, key, iv)
  cipher.setAAD(aad(identity))
  const hash = createHash('sha256')
  const input = createReadStream(source)
  input.on('data', (chunk) => hash.update(chunk))
  await pipeline(input, cipher, createWriteStream(output, { flags: 'wx' }))
  assert.equal(hash.digest('hex'), identity.sha256)
  return {
    identity,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    wrapped: publicEncrypt({ key: publicKey, oaepHash: 'sha256' }, key).toString('base64')
  }
}

export async function restore(source, output, privateKey, info, identity) {
  assert.deepEqual(info.identity, identity)
  const key = privateDecrypt(
    { key: privateKey, oaepHash: 'sha256' },
    Buffer.from(info.wrapped, 'base64')
  )
  const decode = () => {
    const cipher = createDecipheriv(cipherName, key, Buffer.from(info.iv, 'base64'), {
      authTagLength: 16
    })
    cipher.setAAD(aad(identity))
    cipher.setAuthTag(Buffer.from(info.tag, 'base64'))
    return cipher
  }
  const hash = createHash('sha256')
  await pipeline(
    createReadStream(source),
    decode(),
    new Writable({
      write(b, enc, done) {
        hash.update(b)
        done()
      }
    })
  )
  assert.equal(hash.digest('hex'), identity.sha256)
  await pipeline(
    createReadStream(source),
    decode(),
    createWriteStream(output, { flags: 'wx', mode: 0o600 })
  )
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const env = process.env
  assert.equal(env.GITHUB_REPOSITORY, 'Guan21/devcrew-private')
  assert.equal(env.RUNNER_ENVIRONMENT, 'github-hosted')
  assert.equal(env.VM_MODE, 'desktop')
  assert.equal(env.RUNNER_OS, 'Linux')
  assert.equal(env.GITHUB_REF, 'refs/heads/ci/phase2-team-continuity-20261216')
  assert.equal(env.GITHUB_EVENT_NAME, 'workflow_dispatch')
  const source = join(env.RUNNER_TEMP, 'desktop.deb')
  const stat = lstatSync(source)
  assert(stat.isFile() && stat.nlink === 1 && stat.size > 0)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(source)) {
    hash.update(chunk)
  }
  const identity = {
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    driver: env.GITHUB_SHA,
    product: env.PRODUCT_SHA,
    tree: env.PRODUCT_TREE,
    target: 'linux-x64-deb',
    sha256: hash.digest('hex')
  }
  const verified = readFileSync(join(env.RUNNER_TEMP, 'desktop-install.txt'), 'utf8').split('\n')
  for (const [name, value] of [
    ['DEB_SHA256', identity.sha256],
    ['PRODUCT_SHA', identity.product],
    ['PRODUCT_TREE', identity.tree]
  ]) {
    assert(verified.includes(`${name}=${value}`))
  }
  const pub = createPublicKey(readFileSync(new URL('./linux-qa-recipient.pem', import.meta.url)))
  const info = await seal(source, join(env.RUNNER_TEMP, 'installer.bin'), pub, identity)
  writeFileSync(join(env.RUNNER_TEMP, 'envelope.json'), JSON.stringify(info), { flag: 'wx' })
}
