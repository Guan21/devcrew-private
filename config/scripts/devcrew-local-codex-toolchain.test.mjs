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

it.each([
  ['exit', ['-e', 'process.exit(7)'], 10_000, { exitCode: 7, timedOut: false }],
  ['timeout', ['-e', 'setTimeout(() => {}, 30000)'], 100, { timedOut: true }],
  [
    'output',
    ['-e', 'process.stdout.write("x".repeat(6 * 1024 * 1024))'],
    10_000,
    { exitCode: 0, outputTruncated: true }
  ]
])(
  'retains actual %s failure metadata from the shared transport',
  async (_, args, timeout, expected) => {
    const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
    const error = await command('node', args, undefined, undefined, timeout).catch((value) => value)
    expect(error).toBeInstanceOf(Error)
    expect(error.localProcess).toMatchObject({ ...expected, spawnErrorCode: null })
    expect(error.localProcess.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(error.localProcess).toHaveProperty('signal')
    expect(error.localOutput.length).toBeLessThanOrEqual(4000)
  }
)

it('retains spawn failure without inventing an exit or timeout observation', async () => {
  const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
  const error = await command('node', ['-e', ''], join(directory(), 'absent')).catch(
    (value) => value
  )
  expect(error.localProcess).toMatchObject({
    exitCode: null,
    signal: null,
    timedOut: null,
    outputTruncated: null,
    spawnErrorCode: 'ENOENT'
  })
  expect(error.localProcess.elapsedMs).toBeGreaterThanOrEqual(0)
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
