import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'
import { readChecksConfiguration, readExecutionPolicy } from './devcrew-local-codex-ci-config.mjs'
import {
  createCommandRunner,
  loadProcessTransport,
  writeReport,
  workerLockDirectory
} from './devcrew-local-codex-runtime.mjs'

const CHECK_FILES = [
  'devcrew-local-codex-recovery.mjs',
  'devcrew-local-codex-recovery.test.mjs',
  'devcrew-local-codex-failure.mjs',
  'devcrew-local-codex-failure.test.mjs',
  'devcrew-local-codex-continuation.mjs',
  'devcrew-local-codex-continuation.test.mjs',
  'devcrew-local-codex-ci-runner.mjs',
  'devcrew-local-codex-ci-runner.test.mjs',
  'devcrew-local-codex-ci-source.mjs',
  'devcrew-local-codex-ci-source.test.mjs',
  'devcrew-local-codex-ci-workflow.mjs',
  'devcrew-local-codex-ci-workflow.test.mjs',
  'devcrew-local-codex-ci-repository.mjs',
  'devcrew-local-codex-ci-repository.test.mjs',
  'devcrew-local-codex-ci-config.mjs',
  'devcrew-local-codex-ci-config.test.mjs',
  'devcrew-local-codex-ci-api.mjs',
  'devcrew-local-codex-ci-api.test.mjs',
  'devcrew-local-codex-ci-provision.mjs',
  'devcrew-local-codex-ci-provision.test.mjs',
  'devcrew-local-codex-child-types.mjs',
  'devcrew-local-codex-child-types.test.mjs',
  'devcrew-local-codex-prompt.mjs',
  'devcrew-local-codex-prompt.test.mjs',
  'devcrew-local-codex-audit.mjs',
  'devcrew-local-codex-audit-scope.test.mjs',
  'devcrew-local-codex-test-diagnostics.mjs',
  'devcrew-local-codex-test-diagnostics.test.mjs',
  'devcrew-local-codex-status.test.mjs',
  'devcrew-local-codex-worker.mjs',
  'devcrew-local-codex-task.mjs',
  'devcrew-local-codex-outcome.mjs',
  'devcrew-local-codex-outcome.test.mjs',
  'devcrew-local-codex-local-artifact.mjs',
  'devcrew-local-codex-local-artifact.test.mjs',
  'devcrew-local-codex-local-mode.test.mjs',
  'devcrew-local-codex-runtime.mjs',
  'devcrew-local-codex-publication.mjs',
  'devcrew-local-codex-execution.mjs',
  'devcrew-local-codex-bootstrap.mjs',
  'devcrew-local-codex-journal.mjs',
  'devcrew-local-codex-watch.mjs',
  'devcrew-local-codex-startup.mjs',
  'devcrew-local-codex-autonomy.test.mjs',
  'devcrew-local-codex-supervision.test.mjs',
  'devcrew-local-codex-toolchain.test.mjs',
  'devcrew-local-codex-sandbox.test.mjs',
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
      'config/scripts/devcrew-local-codex-recovery.test.mjs',
      'config/scripts/devcrew-local-codex-failure.test.mjs',
      'config/scripts/devcrew-local-codex-continuation.test.mjs',
      'config/scripts/devcrew-local-codex-ci-runner.test.mjs',
      'config/scripts/devcrew-local-codex-ci-source.test.mjs',
      'config/scripts/devcrew-local-codex-ci-workflow.test.mjs',
      'config/scripts/devcrew-local-codex-ci-repository.test.mjs',
      'config/scripts/devcrew-local-codex-ci-config.test.mjs',
      'config/scripts/devcrew-local-codex-ci-api.test.mjs',
      'config/scripts/devcrew-local-codex-ci-provision.test.mjs',
      'config/scripts/devcrew-local-codex-child-types.test.mjs',
      'config/scripts/devcrew-local-codex-prompt.test.mjs',
      'config/scripts/devcrew-local-codex-audit-scope.test.mjs',
      'config/scripts/devcrew-local-codex-test-diagnostics.test.mjs',
      'config/scripts/devcrew-local-codex-status.test.mjs',
      'config/scripts/devcrew-local-codex-worker.test.mjs',
      'config/scripts/devcrew-local-codex-outcome.test.mjs',
      'config/scripts/devcrew-local-codex-local-artifact.test.mjs',
      'config/scripts/devcrew-local-codex-local-mode.test.mjs',
      'config/scripts/devcrew-local-codex-worker-automation.test.mjs',
      'config/scripts/devcrew-local-codex-publication.test.mjs',
      'config/scripts/devcrew-local-codex-autonomy.test.mjs',
      'config/scripts/devcrew-local-codex-supervision.test.mjs',
      'config/scripts/devcrew-local-codex-toolchain.test.mjs',
      'config/scripts/devcrew-local-codex-sandbox.test.mjs'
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

export function parseBootstrapOptions(args) {
  const foreground =
    args.length === 3 &&
    args[0] === '--foreground' &&
    args[1] === '--expected-sha' &&
    /^[0-9a-f]{40}$/.test(args[2])
  if (args.length && !foreground) {
    throw new Error('Use no arguments, or --foreground --expected-sha <full SHA>')
  }
  return { foreground, expectedSha: foreground ? args[2] : null }
}

function waitForRestart(ms, signal) {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      done()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    if (signal.aborted) {
      finish()
    }
  })
}

export async function superviseForeground({
  launch,
  verify,
  signals = process,
  wait = waitForRestart
}) {
  const stop = new AbortController()
  let active
  const drain = () => {
    if (stop.signal.aborted) {
      return
    }
    stop.abort()
    active?.drain()
  }
  signals.on('SIGINT', drain)
  signals.on('SIGTERM', drain)
  try {
    for (let attempt = 0; attempt <= 3; attempt++) {
      if (stop.signal.aborted) {
        return 0
      }
      await verify()
      if (stop.signal.aborted) {
        return 0
      }
      active = launch()
      const code = await active.exit
      active = undefined
      if (code === 0 || stop.signal.aborted || attempt === 3) {
        return code
      }
      await wait(60_000, stop.signal)
    }
  } finally {
    stop.abort()
    signals.removeListener('SIGINT', drain)
    signals.removeListener('SIGTERM', drain)
  }
}

async function main() {
  const { foreground, expectedSha } = parseBootstrapOptions(process.argv.slice(2))
  const root = resolve(process.cwd())
  const home = join(root, '.context', 'devcrew-local-codex')
  const command = await createCommandRunner(root)
  if (foreground && (await command('git', ['rev-parse', 'HEAD'])).trim() !== expectedSha) {
    throw new Error('Startup Worker HEAD differs from installed immutable SHA')
  }
  await verifyBootstrap(root, command)
  const sharedHome = await workerLockDirectory(root, command)
  const localOnly = readExecutionPolicy(sharedHome) === 'local-only'
  const dedicatedCi = !localOnly && existsSync(join(sharedHome, 'ci-repository.json'))
  if (dedicatedCi) {
    readChecksConfiguration(sharedHome)
  }
  if (!foreground && existsSync(join(sharedHome, 'worker.lock'))) {
    throw new Error('A worker lock already exists')
  }
  mkdirSync(home, { recursive: true })
  const { spawnProcess } = await loadProcessTransport(root)
  const output = openSync(join(home, 'worker.log'), 'a')
  try {
    const spawnWorker = (drainToken) =>
      spawnProcess({
        program: process.execPath,
        args: [
          join(root, 'config/scripts/devcrew-local-codex-worker.mjs'),
          '--watch',
          '--publish-status',
          ...(localOnly ? [] : ['--publish-drafts']),
          ...(localOnly ? ['--local-only'] : []),
          ...(dedicatedCi ? ['--dedicated-ci'] : [])
        ],
        cwd: root,
        detached: !foreground,
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1', DEVCREW_DRAIN_TOKEN: drainToken },
        stdio: ['ignore', output, output]
      })
    if (foreground) {
      process.exitCode = await superviseForeground({
        verify: async () => {
          requireExternalOmxState(root)
          if (
            (await command('git', ['rev-parse', 'HEAD'])).trim() !== expectedSha ||
            (await command('git', ['status', '--porcelain'])).trim()
          ) {
            throw new Error('Startup Worker drift blocks restart')
          }
          requireExternalOmxState(root)
        },
        launch: () => {
          const drainToken = randomUUID()
          const child = spawnWorker(drainToken)
          return {
            exit: new Promise((done) => {
              child.once('error', () => done(1))
              child.once('exit', (code) => done(code ?? 1))
            }),
            drain: () =>
              writeReport(join(sharedHome, 'drain.json'), {
                token: drainToken,
                workerSha: expectedSha
              })
          }
        }
      })
      return
    }
    const child = spawnWorker(randomUUID())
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
