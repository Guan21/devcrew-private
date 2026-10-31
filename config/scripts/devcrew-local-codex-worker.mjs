import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import {
  acquireWorkerLock,
  createCommandRunner,
  publishReport,
  readReport,
  workerLockDirectory,
  writeReport
} from './devcrew-local-codex-runtime.mjs'
import {
  changedPaths,
  parsePaths,
  publishDraft,
  sourceFingerprint
} from './devcrew-local-codex-publication.mjs'
import {
  createCodexContext,
  requireCodexEvidence,
  requireExternalOmxState
} from './devcrew-local-codex-execution.mjs'

const PREFIX = 'DEVCREW_LOCAL_CODEX_TASK_V1\n'
const BASE = '01ee74928a24a14d787ed65ed191134bddc7f368'
const SHA = /^[0-9a-f]{40}$/
const BRANCH = /^(?:fix|feature|review|chore)\/[a-z0-9][a-z0-9/_-]{3,140}$/
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/

export function parseTrustedTask(comment) {
  if (comment?.user?.login !== 'Guan21' || comment.author_association !== 'OWNER') {
    return null
  }
  if (typeof comment.body !== 'string' || !comment.body.startsWith(PREFIX)) {
    return null
  }
  if (comment.body.length > 7000) {
    throw new Error('Task comment too large')
  }
  const task = JSON.parse(comment.body.slice(PREFIX.length))
  if (!task || Array.isArray(task) || typeof task !== 'object') {
    throw new Error('Invalid task')
  }
  const keys = Object.keys(task).sort().join(',')
  const publishing = keys === 'branch,files,goal,id,mode,publish,sha'
  if (
    (!publishing && keys !== 'branch,goal,id,mode,sha') ||
    typeof task.branch !== 'string' ||
    !BRANCH.test(task.branch) ||
    task.branch.includes('..') ||
    task.branch.includes('//') ||
    /[/.]$/.test(task.branch) ||
    task.branch.split('/').some((part) => part.endsWith('.lock')) ||
    typeof task.sha !== 'string' ||
    !SHA.test(task.sha) ||
    typeof task.id !== 'string' ||
    !ID.test(task.id) ||
    !['qa', 'repair'].includes(task.mode) ||
    typeof task.goal !== 'string' ||
    task.goal.length < 12 ||
    task.goal.length > 1400
  ) {
    throw new Error('Task schema invalid')
  }
  if (
    publishing &&
    (task.mode !== 'repair' ||
      task.publish !== true ||
      !Array.isArray(task.files) ||
      task.files.length < 1 ||
      task.files.length > 20 ||
      new Set(task.files).size !== task.files.length ||
      task.files.some(
        (path) =>
          typeof path !== 'string' ||
          !/^src\/(?:main|preload|renderer|shared)\/[a-zA-Z0-9_./-]+\.tsx?$/.test(path) ||
          path.split('/').some((part) => !part || part === '.' || part === '..')
      ))
  ) {
    throw new Error('Publication requires an explicit source-file allowlist')
  }
  return task
}

export function selectPendingTasks(comments, completed) {
  const seen = new Set(completed)
  return comments.flatMap((comment) => {
    let task
    try {
      task = parseTrustedTask(comment)
    } catch {
      return []
    }
    if (!task || seen.has(task.id)) {
      return []
    }
    seen.add(task.id)
    return [task]
  })
}

export function parseOptions(args) {
  const [mode, ...options] = args
  if (!['--once', '--watch'].includes(mode)) {
    throw new Error('Use --once or --watch')
  }
  const result = { mode, publish: false, drafts: false, taskId: null }
  for (let i = 0; i < options.length; i++) {
    if (options[i] === '--publish-status') {
      result.publish = true
    } else if (options[i] === '--publish-drafts') {
      result.drafts = true
    } else if (options[i] === '--task-id' && ID.test(options[i + 1] ?? '')) {
      result.taskId = options[++i]
    } else {
      throw new Error('Unknown or invalid worker option')
    }
  }
  return result
}

export async function runTask(root, task, options, command) {
  const home = join(root, '.context', 'devcrew-local-codex')
  mkdirSync(home, { recursive: true })
  const reportFile = join(home, `${task.id}.json`)
  const previous = readReport(reportFile)
  if (previous) {
    if (previous.version !== 2 || previous.task !== JSON.stringify(task)) {
      throw new Error('Recorded task ID cannot be reused or edited')
    }
    if (previous.passed && !previous.codex) {
      throw new Error('Recorded PASS lacks command evidence; use a fresh task ID')
    }
    if (options.publish) {
      await publishReport(previous, reportFile, command)
    }
    return previous
  }
  const report = {
    version: 2,
    task: JSON.stringify(task),
    id: task.id,
    sha: task.sha,
    mode: task.mode,
    passed: false,
    published: false,
    workerSha: options.workerSha ?? null,
    steps: []
  }
  const worktree = join(home, 'worktrees', task.id)
  let active = 'setup'
  const step = async (name, binary, args, input, timeout = 70 * 60_000, env) => {
    active = name
    try {
      const stdout = await command(binary, args, worktree, input, timeout, env)
      report.steps.push({ name, passed: true, output: stdout.slice(-2500) })
      return stdout
    } catch (error) {
      report.steps.push({ name, passed: false, output: error.localOutput ?? String(error) })
      throw error
    }
  }
  const git = (...args) => command('git', ['-C', worktree, ...args])
  try {
    if (task.publish && !options.drafts) {
      throw new Error('Start with --publish-drafts for this task')
    }
    if (existsSync(worktree)) {
      throw new Error('Unrecorded worktree exists; refusing to overwrite')
    }
    await command('git', [
      'fetch',
      'origin',
      '--no-tags',
      `refs/heads/${task.branch}:refs/remotes/origin/${task.branch}`
    ])
    if (
      (await command('git', ['rev-parse', `refs/remotes/origin/${task.branch}`])).trim() !==
      task.sha
    ) {
      throw new Error('Remote HEAD differs from pinned SHA')
    }
    mkdirSync(join(home, 'worktrees'), { recursive: true })
    await command('git', ['worktree', 'add', '--detach', worktree, task.sha])
    await step('install', 'corepack', [
      'pnpm',
      'install',
      '--frozen-lockfile',
      '--prefer-offline',
      '--ignore-scripts'
    ])
    const prompt = [
      'Follow AGENTS.md. This detached worktree is your primary working directory.',
      'Do not read/edit another worktree or production credentials. Keep apps hidden.',
      'Never commit, push, merge, deploy, enable Actions or activate live GitHub Source.',
      `Mode: ${task.mode}; pinned SHA: ${task.sha}.`,
      task.mode === 'qa'
        ? 'Read-only inspection. Do not edit files or run write-requiring tests.'
        : 'Repair only the task scope. Do not weaken tests or change checker configuration.',
      task.files ? `Allowed edits: ${task.files.join(', ')}` : '',
      'The parent worker runs deterministic checks and handles permitted publication.',
      'Use your command tool to read git HEAD and inspect this worktree inventory.',
      'Return status completed with the observed headSha only after successful inspection; otherwise return blocked with an empty headSha.',
      `Goal: ${task.goal}`
    ].join('\n\n')
    const context = createCodexContext(home, task.id)
    const output = await step(
      'codex',
      'codex',
      [
        '--ask-for-approval',
        'never',
        'exec',
        '--json',
        '--output-schema',
        context.schema,
        '--sandbox',
        task.mode === 'qa' ? 'read-only' : 'workspace-write',
        '-'
      ],
      prompt,
      undefined,
      context.env
    )
    active = 'codex-evidence'
    report.codex = requireCodexEvidence(output, task.sha)
    active = 'source-integrity'
    requireExternalOmxState(worktree)
    if ((await git('rev-parse', 'HEAD')).trim() !== task.sha) {
      throw new Error('Agent changed HEAD')
    }
    const changed = await changedPaths(git)
    const status = (await git('status', '--porcelain')).trim()
    if (
      (task.mode === 'qa' && status) ||
      (task.publish && changed.some((path) => !task.files.includes(path)))
    ) {
      throw new Error('Unauthorized edits')
    }
    const pinned = parsePaths(
      await git('diff', '--name-only', '--diff-filter=ACMR', '-z', BASE, task.sha, '--')
    )
    const paths = [...new Set([...pinned, ...changed])].sort()
    if (
      paths.some((path) => !/^[a-zA-Z0-9_./-]+$/.test(path) || !existsSync(join(worktree, path)))
    ) {
      throw new Error('Unsafe or deleted validation path')
    }
    const tests = paths.filter((path) => /\.(?:test|spec)\.(?:ts|tsx|mjs)$/.test(path))
    const sources = paths.filter((path) => /\.(?:ts|tsx|mjs)$/.test(path))
    report.counts = { paths: paths.length, tests: tests.length, sources: sources.length }
    const fingerprint = await sourceFingerprint(worktree, paths)
    const checks = []
    if (tests.length) {
      checks.push([
        'vitest',
        'node_modules/vitest/vitest.mjs',
        ['run', '--config', 'config/vitest.config.ts', '--maxWorkers=2', ...tests]
      ])
    }
    checks.push(
      [
        'typecheck-node',
        'node_modules/typescript/bin/tsc',
        ['--noEmit', '-p', 'config/tsconfig.node.json']
      ],
      [
        'typecheck-web',
        'node_modules/typescript/bin/tsc',
        ['--noEmit', '-p', 'config/tsconfig.tc.web.json']
      ]
    )
    for (let i = 0; i < sources.length; i += 25) {
      checks.push(
        [`lint-${i}`, 'node_modules/oxlint/bin/oxlint', sources.slice(i, i + 25)],
        [`format-${i}`, 'node_modules/oxfmt/bin/oxfmt', ['--check', ...sources.slice(i, i + 25)]]
      )
    }
    checks.push(['corp-scan', 'config/scripts/corporate-forbidden-endpoint-scanner.mjs', []])
    let passed = true
    for (const [name, entry, args] of checks) {
      try {
        await step(name, 'node', [entry, ...args])
      } catch {
        passed = false
      }
    }
    active = 'final-integrity'
    requireExternalOmxState(worktree)
    if (
      (await sourceFingerprint(worktree, paths)) !== fingerprint ||
      (await git('rev-parse', 'HEAD')).trim() !== task.sha ||
      (await git('status', '--porcelain')).trim() !== status
    ) {
      throw new Error('Validated source changed during checks')
    }
    if (passed && task.publish) {
      active = 'draft-publication'
      const pr = await publishDraft(task, worktree, command, fingerprint, paths)
      if (pr && !/^https:\/\/github\.com\/Guan21\/devcrew-private\/pull\/\d+$/.test(pr)) {
        throw new Error('Unexpected publication response')
      }
      report.pr = pr
    }
    report.passed = passed
  } catch (error) {
    if (!report.steps.some((item) => item.name === active && !item.passed)) {
      report.steps.push({ name: active, passed: false, output: error.localOutput ?? String(error) })
    }
  }
  writeReport(reportFile, report)
  if (options.publish) {
    await publishReport(report, reportFile, command)
  }
  return report
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const root = resolve(process.cwd())
  const command = await createCommandRunner(root)
  options.workerSha = (await command('git', ['rev-parse', 'HEAD'])).trim()
  if (resolve((await command('git', ['rev-parse', '--show-toplevel'])).trim()) !== root) {
    throw new Error('Start in the primary repository root')
  }
  const lock = acquireWorkerLock(await workerLockDirectory(root, command))
  writeFileSync(join(lock, 'pid.json'), JSON.stringify({ pid: process.pid }))
  const release = () => rmSync(lock, { recursive: true, force: true })
  process.once('exit', release)
  process.once('SIGINT', () => process.exit(130))
  process.once('SIGTERM', () => process.exit(143))
  try {
    do {
      try {
        const pages = JSON.parse(
          await command('gh', [
            'api',
            'repos/Guan21/devcrew-private/issues/20/comments?per_page=100',
            '--paginate',
            '--slurp'
          ])
        )
        const tasks = selectPendingTasks(pages.flat(), new Set()).filter(
          (task) => !options.taskId || options.taskId === task.id
        )
        if (options.taskId && tasks.length !== 1) {
          throw new Error('Requested task not found')
        }
        for (const task of tasks) {
          try {
            const result = await runTask(root, task, options, command)
            console.log(`[devcrew-worker] ${task.id}: ${result.passed ? 'PASS' : 'FAIL'}`)
            if (!result.passed && options.mode === '--once') {
              process.exitCode = 1
            }
          } catch (error) {
            console.error(`[devcrew-worker] ${task.id}: ${String(error)}`)
            if (options.mode === '--once') {
              process.exitCode = 1
            }
          }
        }
      } catch (error) {
        console.error(`[devcrew-worker] ${String(error)}`)
        if (options.mode === '--once') {
          process.exitCode = 1
        }
      }
      if (options.mode === '--once') {
        break
      }
      await new Promise((done) => setTimeout(done, 90_000))
    } while (options.mode === '--watch')
  } finally {
    release()
  }
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  main().catch((error) => {
    console.error(`[devcrew-worker] ${String(error)}`)
    process.exitCode = 1
  })
}
