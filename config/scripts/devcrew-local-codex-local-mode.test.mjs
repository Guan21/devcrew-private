import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { runTask } from './devcrew-local-codex-worker.mjs'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
import { verifyLocalArtifact } from './devcrew-local-codex-local-artifact.mjs'
import { executeJournaledTask, readCompletedTask } from './devcrew-local-codex-journal.mjs'
import { selectContinuation } from './devcrew-local-codex-continuation.mjs'
import { publishReport } from './devcrew-local-codex-runtime.mjs'

const roots = []
const source = 'src/shared/local-example.ts'
const test = 'src/shared/local-example.test.ts'
const files = [source, test]
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function fixture(mode, { edit = mode === 'repair', failCheck } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'worker-local-mode-'))
  roots.push(root)
  const realGit = (args, cwd = root, input, env) =>
    execFileSync('git', args, {
      cwd,
      input,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...env }
    })
  realGit(['init', '--quiet'])
  realGit(['config', 'core.hooksPath', '.fixture-no-hooks'])
  realGit(['config', 'core.longpaths', 'true'])
  mkdirSync(join(root, 'src/shared'), { recursive: true })
  writeFileSync(join(root, '.gitignore'), '.context/\n')
  writeFileSync(join(root, source), 'export const value = 1\n')
  writeFileSync(join(root, test), 'export const expectedValue = 1\n')
  realGit(['add', '--', '.gitignore', ...files])
  realGit([
    '-c',
    'user.name=Local mode fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'Prepare local mode fixture'
  ])
  const sha = realGit(['rev-parse', 'HEAD']).trim()
  const task = {
    id: `local-mode-${mode}`,
    branch: 'review/local-mode-fixture',
    sha,
    workerSha: sha,
    mode,
    typecheck: 'deferred',
    publish: false,
    files,
    goal: 'Inspect or repair only the explicitly scoped local fixture.'
  }
  const worktree = join(root, '.context/devcrew-local-codex/worktrees', task.id)
  const calls = []
  const command = async (binary, args, cwd, input, timeout, env) => {
    calls.push({ binary, args, cwd, input, timeout, env })
    if (binary === 'git') {
      if (args[0] === 'fetch') {
        return ''
      }
      if (args[0] === 'rev-parse' && args[1]?.startsWith('refs/remotes/')) {
        return sha
      }
      return realGit(args, cwd, input, env)
    }
    if (binary === 'codex') {
      if (args[0] === 'sandbox') {
        return sha
      }
      if (edit) {
        writeFileSync(join(worktree, source), 'export const value = 2\n')
      }
      return [
        {
          type: 'item.completed',
          item: {
            type: 'command_execution',
            command: 'git rev-parse HEAD',
            status: 'completed',
            exit_code: 0
          }
        },
        {
          type: 'item.completed',
          item: {
            type: 'agent_message',
            text: JSON.stringify({ status: 'completed', headSha: sha })
          }
        },
        { type: 'turn.completed' }
      ]
        .map((event) => JSON.stringify(event))
        .join('\n')
    }
    if (binary === 'gh') {
      throw new Error('Local validation must not call GitHub')
    }
    if (binary === 'node' && args[0] === failCheck) {
      throw new Error('Scoped local check failed')
    }
    return 'Local command completed\n'
  }
  return {
    root,
    worktree,
    task,
    calls,
    command,
    realGit,
    options: { workerSha: sha, localOnly: true, publish: false, drafts: false }
  }
}

function expectLocalCommands(f) {
  const commands = f.calls.map(({ binary, args }) => `${binary} ${args.join(' ')}`)
  expect(
    commands.some((value) => /typescript[\\/]bin[\\/]tsc|typecheck:|\btsgo\b/.test(value))
  ).toBe(false)
  expect(f.calls.some(({ binary }) => binary === 'gh')).toBe(false)
  expect(
    f.calls.some(
      ({ binary, args }) =>
        binary === 'git' && args.some((arg) => ['push', 'commit', 'commit-tree'].includes(arg))
    )
  ).toBe(false)
  expect(
    f.calls.some(({ binary, args }) => binary === 'git' && args.includes('--diff-filter=ACMR'))
  ).toBe(false)
  expect(
    f.calls.some(({ args }) => args.includes('01ee74928a24a14d787ed65ed191134bddc7f368'))
  ).toBe(false)
  const vitest = f.calls.find(
    ({ binary, args }) => binary === 'node' && args[0] === 'node_modules/vitest/vitest.mjs'
  )
  expect(vitest.args).toContain('--maxWorkers=1')
  expect(vitest.args.filter((arg) => arg.endsWith('.test.ts'))).toEqual([test])
  const lint = f.calls.find(
    ({ binary, args }) => binary === 'node' && args[0] === 'node_modules/oxlint/bin/oxlint'
  )
  expect(lint.args.slice(1).sort()).toEqual([...files].sort())
}

it('completes immutable scoped QA as LOCAL_READY without a patch or full PASS', async () => {
  const f = fixture('qa')
  const report = await runTask(f.root, f.task, f.options, f.command)
  expect(reportOutcome(report)).toBe('LOCAL_READY')
  expect(report).toMatchObject({
    passed: false,
    localChecksPassed: true,
    validation: 'pending',
    localArtifact: null,
    counts: { paths: 2, tests: 1, sources: 2 }
  })
  expect(report.localValidation.tree).toBe(f.realGit(['rev-parse', 'HEAD^{tree}']).trim())
  expect(report.pr).toBeUndefined()
  expectLocalCommands(f)
})

it('preserves a reviewed repair as a local patch without changing the real index or HEAD', async () => {
  const f = fixture('repair')
  const report = await runTask(f.root, f.task, f.options, f.command)
  expect(reportOutcome(report)).toBe('LOCAL_READY')
  expect(report.passed).toBe(false)
  expect(verifyLocalArtifact(f.root, report.localArtifact, f.task.sha)).toBe(true)
  const patch = readFileSync(report.localArtifact.path, 'utf8')
  expect(patch).toContain('-export const value = 1')
  expect(patch).toContain('+export const value = 2')
  expect(report.localArtifact.files).toEqual([source])
  expect(f.realGit(['rev-parse', 'HEAD']).trim()).toBe(f.task.sha)
  expect(f.realGit(['diff', '--cached', '--name-only'])).toBe('')
  expect(f.realGit(['-C', f.worktree, 'rev-parse', 'HEAD']).trim()).toBe(f.task.sha)
  expect(f.realGit(['-C', f.worktree, 'diff', '--cached', '--name-only'])).toBe('')
  expect(report.pr).toBeUndefined()
  expectLocalCommands(f)
})

it.each([
  ['a failed scoped checker', { failCheck: 'node_modules/oxlint/bin/oxlint' }, 'lint-0'],
  ['a repair with no changes', { edit: false }, 'local-artifact']
])(
  'retains FAIL for %s without a completion claim or artifact',
  async (_label, setup, failedStep) => {
    const f = fixture('repair', setup)
    const report = await runTask(f.root, f.task, f.options, f.command)
    expect(reportOutcome(report)).toBe('FAIL')
    expect(report.passed).toBe(false)
    expect(report.outcome).toBeUndefined()
    expect(report.localArtifact).toBeUndefined()
    expect(report.steps).toContainEqual(
      expect.objectContaining({ name: failedStep, passed: false })
    )
    expect(
      existsSync(join(f.root, '.context/devcrew-local-artifacts', f.task.id, 'repair.patch'))
    ).toBe(false)
    expect(report.pr).toBeUndefined()
    expectLocalCommands(f)
  }
)

it('refuses legacy CI work before any source, model or checker command in local-only mode', async () => {
  const f = fixture('qa')
  await expect(
    runTask(f.root, { ...f.task, typecheck: 'isolated-ci' }, f.options, f.command)
  ).rejects.toThrow(/local-only execution policy/)
  expect(f.calls).toEqual([])
})
it('keeps local delivery separate from PASS/FAIL and detects artifact drift before continuation', async () => {
  const f = fixture('repair')
  const home = join(f.root, 'journal')
  const item = await executeJournaledTask(home, f.task, f.task.workerSha, () =>
    runTask(f.root, f.task, f.options, f.command)
  )
  let posted
  await publishReport(item.report, item.path, async (_binary, args, _cwd, input) => {
    if (args.includes('POST')) {
      posted = JSON.parse(input).body
    }
    return '[[]]'
  })
  expect(posted).toContain('Result: LOCAL_READY')
  expect(posted).toContain('full typechecks pending')
  expect(posted).not.toContain('Result: PASS')
  expect(posted).not.toContain('Result: FAIL')
  expect(posted).not.toContain(f.root)
  const child = {
    ...f.task,
    mode: 'qa',
    id: 'next-local-task',
    after: { taskId: f.task.id, result: 'LOCAL_READY' }
  }
  expect(
    selectContinuation(home, [f.task, child], new Set([f.task.id]), f.task.workerSha, true).task
  ).toEqual(child)
  writeFileSync(item.report.localArtifact.path, 'changed after delivery')
  let networkCalls = 0
  await expect(
    publishReport({ ...item.report, published: false }, item.path, async () => {
      networkCalls++
      return '[[]]'
    })
  ).rejects.toThrow(/changed/)
  expect(networkCalls).toBe(0)
  expect(() => readCompletedTask(home, f.task.id)).toThrow(/changed/)
  expect(() =>
    selectContinuation(home, [f.task, child], new Set([f.task.id]), f.task.workerSha, true)
  ).toThrow(/changed/)
})
