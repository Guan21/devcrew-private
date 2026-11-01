import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createCommandRunner, prepareHookEnvironment } from './devcrew-local-codex-runtime.mjs'

const roots = []
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-toolchain-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it.runIf(process.platform === 'win32')(
  'runs the original pnpm hook command under a scheduler PATH without global mutation',
  async () => {
    const root = resolve(import.meta.dirname, '../..')
    const original = process.env.PATH ?? process.env.Path
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key.toLowerCase() !== 'path')
    )
    env.PATH = [
      'C:\\Program Files\\nodejs',
      'C:\\Program Files\\Git\\cmd',
      join(process.env.SystemRoot, 'System32')
    ].join(delimiter)
    const command = await createCommandRunner(root, env)
    const result = await command('git', [
      '-c',
      'alias.worker-pnpm-probe=!pnpm --version',
      'worker-pnpm-probe'
    ])
    expect(result.trim()).toBe('12.0.0')
    expect(process.env.PATH ?? process.env.Path).toBe(original)
  }
)

it.runIf(process.platform === 'win32')(
  'refuses linked hook metadata and failed or incomplete Corepack preparation',
  async () => {
    const linked = directory()
    symlinkSync(directory(), join(linked, '.context'), 'junction')
    let calls = 0
    const success = async () => {
      calls++
      return { code: 0, stdout: '', stderr: '' }
    }
    await expect(prepareHookEnvironment(linked, success)).rejects.toThrow('regular metadata')
    expect(calls).toBe(0)
    await expect(prepareHookEnvironment(directory(), success)).rejects.toThrow('regular pnpm')
    await expect(
      prepareHookEnvironment(directory(), async () => ({ code: 1, stdout: '', stderr: 'denied' }))
    ).rejects.toThrow('preparation failed')
  }
)
