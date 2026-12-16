import test from 'node:test'
import assert from 'node:assert/strict'
import { generateKeyPairSync, createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seal, restore } from './linux-qa-transport.mjs'

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 3072 })
test('authenticate the exact installer and its source before delivery', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-transport-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = join(dir, 'sample'),
    sealed = join(dir, 'package.bin'),
    output = join(dir, 'recovered')
  const data = Buffer.from('sample-installer'.repeat(10000))
  writeFileSync(source, data)
  const identity = { run: '42', sha256: createHash('sha256').update(data).digest('hex') }
  const info = await seal(source, sealed, publicKey, identity)
  assert(!readFileSync(sealed).includes('sample-installer'))
  await assert.rejects(restore(sealed, output, privateKey, info, { ...identity, run: '43' }))
  assert(!existsSync(output))
  await restore(sealed, output, privateKey, info, identity)
  assert.deepEqual(readFileSync(output), data)
  await assert.rejects(restore(sealed, output, privateKey, info, identity))
  const bytes = readFileSync(sealed)
  bytes[0] ^= 1
  writeFileSync(sealed, bytes)
  await assert.rejects(restore(sealed, `${output}-bad`, privateKey, info, identity))
  assert(!existsSync(`${output}-bad`))
  assert.deepEqual(readFileSync(output), data)
})
