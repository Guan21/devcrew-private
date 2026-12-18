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
  assert.equal(env.DEVCREW_INTERNAL_BETA, '1')
  const manifest = JSON.parse(readFileSync('p/dist/installer-identity.json', 'utf8'))
  assert.equal(manifest.commit, env.ORCA_BUILD_COMMIT)
  assert.equal(manifest.tree, env.PRODUCT_TREE)
  assert.equal(manifest.product.dirty, false)
  assert(['windows-x64', 'macos-arm64', 'macos-x64'].includes(env.TARGET))
  const ext = env.TARGET === 'windows-x64' ? 'exe' : 'dmg'
  assert.equal(manifest.file, `devcrew-beta-1.4.197-beta.2-${env.TARGET}.${ext}`)
  const source = join('p', 'dist', manifest.file)
  const stat = lstatSync(source)
  assert(stat.isFile() && stat.nlink === 1 && stat.size === manifest.bytes)
  const identity = {
    run: env.GITHUB_RUN_ID,
    attempt: env.GITHUB_RUN_ATTEMPT,
    driver: env.GITHUB_SHA,
    product: manifest.commit,
    tree: manifest.tree,
    target: env.TARGET,
    sha256: manifest.sha256
  }
  const pub = createPublicKey(readFileSync(new URL('./beta-recipient.pem', import.meta.url)))
  const info = await seal(source, join(env.RUNNER_TEMP, 'installer.bin'), pub, identity)
  writeFileSync(join(env.RUNNER_TEMP, 'envelope.json'), JSON.stringify(info), { flag: 'wx' })
}
