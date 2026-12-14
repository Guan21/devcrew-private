import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { createLanController } from './src/main/lan-team/controller'
const key = randomBytes(32)
const storage = {
  isEncryptionAvailable: () => true,
  encryptString(value) {
    const nonce = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, nonce)
    const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), data])
  },
  decryptString(bytes) {
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    cipher.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString('utf8')
  }
}
async function main() {
  const app = createLanController(join(tmpdir(), 'team'), storage)
  await app.restore()
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  process.stdout.write('{"ready":true}\n')
  try {
    for await (const line of reader) {
      const command = JSON.parse(line)
      if (command.type === 'quit') {
        break
      }
      const state = await app.command(command)
      process.stdout.write(`${JSON.stringify(state)}\n`)
    }
  } finally {
    await app.close()
  }
  process.stdin.destroy()
  await new Promise((resolve) => process.stdout.write('{"stopped":true}\n', resolve))
}
main().catch(() => {
  process.exitCode = 1
})
