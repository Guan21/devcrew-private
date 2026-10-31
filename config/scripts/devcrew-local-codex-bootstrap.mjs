import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'
import {
  createCommandRunner,
  loadProcessTransport,
  workerLockDirectory
} from './devcrew-local-codex-runtime.mjs'

const CHECK_FILES = [
  'devcrew-local-codex-worker.mjs',
  'devcrew-local-codex-runtime.mjs',
  'devcrew-local-codex-publication.mjs',
  'devcrew-local-codex-execution.mjs',
  'devcrew-local-codex-bootstrap.mjs',
  'devcrew-local-codex-worker.test.mjs',
  'devcrew-local-codex-worker-automation.test.mjs',
  'devcrew-local-codex-publication.test.mjs'
].map((file) => `config/scripts/${file}`)

export async function verifyBootstrap(root, command) {
  if (resolve((await command('git', ['rev-parse', '--show-toplevel'])).trim()) !== root) {
    throw new Error('Start from the primary repository root')
  }
  requireExternalOmxState(root)
  if ((await command('git', ['status', '--porcelain'])).trim()) {
    throw new Error('Bootstrap requires a clean dedicated worktree')
  }
  const repository = JSON.parse(await command('gh', ['api', 'repos/Guan21/devcrew-private']))
  if (repository.private !== true) {
    throw new Error('Private repository access required')
  }
  await command('codex', ['--version'])
  await command(
    'node',
    [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      'config/vitest.config.ts',
      '--maxWorkers=2',
      'config/scripts/devcrew-local-codex-worker.test.mjs',
      'config/scripts/devcrew-local-codex-worker-automation.test.mjs',
      'config/scripts/devcrew-local-codex-publication.test.mjs'
    ],
    root,
    undefined,
    10 * 60_000
  )
  await command('node', ['node_modules/oxlint/bin/oxlint', ...CHECK_FILES])
  await command('node', ['node_modules/oxfmt/bin/oxfmt', '--check', ...CHECK_FILES])
  requireExternalOmxState(root)
  if ((await command('git', ['status', '--porcelain'])).trim()) {
    throw new Error('Bootstrap checks changed the worktree')
  }
}

async function main() {
  if (process.argv.length !== 2) {
    throw new Error('Bootstrap takes no arguments')
  }
  const root = resolve(process.cwd())
  const home = join(root, '.context', 'devcrew-local-codex')
  const command = await createCommandRunner(root)
  await verifyBootstrap(root, command)
  const sharedHome = await workerLockDirectory(root, command)
  if (existsSync(join(sharedHome, 'worker.lock'))) {
    throw new Error('A worker lock already exists')
  }
  mkdirSync(home, { recursive: true })
  const { spawnProcess } = await loadProcessTransport(root)
  const output = openSync(join(home, 'worker.log'), 'a')
  try {
    const child = spawnProcess({
      program: process.execPath,
      args: [
        join(root, 'config/scripts/devcrew-local-codex-worker.mjs'),
        '--watch',
        '--publish-status',
        '--publish-drafts'
      ],
      cwd: root,
      detached: true,
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: ['ignore', output, output]
    })
    await new Promise((ready, reject) => {
      child.once('spawn', ready)
      child.once('error', reject)
    })
    child.unref()
    for (let attempt = 0; attempt < 100; attempt++) {
      const marker = join(sharedHome, 'worker.lock', 'pid.json')
      if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).pid === child.pid) {
        writeFileSync(join(home, 'worker-session.json'), JSON.stringify({ pid: child.pid }))
        console.log('Worker started; task results are posted automatically to Private Issue #20.')
        return
      }
      await new Promise((done) => setTimeout(done, 100))
    }
    throw new Error('Worker readiness unverified; inspect the local worker log before retrying')
  } finally {
    closeSync(output)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    console.error(`[devcrew-bootstrap] ${String(error)}`)
    process.exitCode = 1
  })
}
