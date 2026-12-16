import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { createLanController } from './src/main/lan-team/controller'
import { hasLanIdentity } from './src/main/lan-team/identity'
import { isVirtualBridgeInterface } from './src/shared/pairing-address-auto-selection'

function adapterStatus(expected) {
  for (const [name, rows] of Object.entries(networkInterfaces())) {
    const entry = rows?.find((row) => row.family === 'IPv4' && row.address === expected)
    if (!entry) {
      continue
    }
    if (entry.internal || entry.netmask !== '255.255.255.0') {
      return 'UNSUITABLE'
    }
    return isVirtualBridgeInterface(name) ? 'VIRTUAL' : 'AVAILABLE'
  }
  return 'MISSING'
}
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
  const dir = join(tmpdir(), 'team')
  const app = createLanController(dir, storage)
  await app.restore()
  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  process.stdout.write('{"ready":true}\n')
  try {
    for await (const line of reader) {
      const command = JSON.parse(line)
      if (command.type === 'quit') {
        break
      }
      if (
        command.type === 'queue' &&
        process.platform === 'linux' &&
        process.env.DEVCREW_QUEUE_VM === '1'
      ) {
        const { default: lab } = await import(pathToFileURL('/queue.cjs').href)
        const state = await app.command({ type: 'status' })
        const answer = await lab
          .runQueue(command, state, '192.168.93.1')
          .catch(() => ({ blocked: 'QUEUE_ASSERTION' }))
        process.stdout.write(`${JSON.stringify(answer)}\n`)
        continue
      }
      const state =
        command.type === 'interface' && process.platform === 'win32'
          ? {
              ...(await app.command({ type: 'status' })),
              adapter: adapterStatus(command.expected),
              identity: hasLanIdentity(dir)
            }
          : await app.command(command)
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
