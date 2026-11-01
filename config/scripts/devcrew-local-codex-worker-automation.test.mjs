import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseOptions, parseTrustedTask, runTask } from './devcrew-local-codex-worker.mjs'
import {
  acquireWorkerLock,
  createCommandRunner,
  publishReport,
  workerLockDirectory
} from './devcrew-local-codex-runtime.mjs'
import { createCodexContext, requireCodexEvidence } from './devcrew-local-codex-execution.mjs'
import { publishDraft, sourceFingerprint } from './devcrew-local-codex-publication.mjs'
import { verifyBootstrap } from './devcrew-local-codex-bootstrap.mjs'

const roots = []
const SHA = 'd1001c90481ae4dc877f8852512d91220a4b9dbf'
const task = {
  branch: 'fix/116-g2-format-only-integration',
  goal: 'Inspect the offline source boundary.',
  id: 'g2-closed-loop-check',
  mode: 'qa',
  sha: SHA
}
const paths = ['src/main/example.test.ts', 'src/main/example.ts']
const options = { publish: false, drafts: false }
function evidence({ command = true, status = 'completed', sha = SHA } = {}) {
  return [
    ...(command
      ? [
          {
            type: 'item.completed',
            item: { type: 'command_execution', status: 'completed', exit_code: 0 }
          }
        ]
      : []),
    {
      type: 'item.completed',
      item: { type: 'agent_message', text: JSON.stringify({ status, headSha: sha }) }
    },
    { type: 'turn.completed' }
  ]
    .map((event) => JSON.stringify(event))
    .join('\n')
}
function directory() {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-worker-'))
  roots.push(root)
  return root
}
function comment(value) {
  return {
    user: { login: 'Guan21' },
    author_association: 'OWNER',
    body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(value)}`
  }
}
function fixture(overrides = {}) {
  const root = directory()
  const worktree = join(root, '.context', 'devcrew-local-codex', 'worktrees', task.id)
  const calls = []
  const state = { dirty: false, changed: [], pages: [[]], ...overrides }
  const command = async (bin, args, cwd, input, timeout, env) => {
    calls.push({ bin, args, cwd, input, timeout, env })
    if (state.intercept) {
      const response = await state.intercept(bin, args, cwd, input)
      if (response !== undefined) {
        return response
      }
    }
    if (bin === 'git') {
      if (args[0] === 'worktree') {
        mkdirSync(join(worktree, 'src/main'), { recursive: true })
        for (const path of paths) {
          writeFileSync(join(worktree, path), 'export const value = 1\n')
        }
      }
      const operation = args[0] === '-C' ? args[2] : args[0]
      if (operation === 'rev-parse') {
        return state.head ?? SHA
      }
      if (operation === 'status') {
        return state.dirty ? ' M src/main/example.ts\n' : ''
      }
      if (operation === 'diff') {
        return args.includes('--diff-filter=ACMR')
          ? `${paths.join('\0')}\0`
          : state.changed.join('\0') + (state.changed.length ? '\0' : '')
      }
      return ''
    }
    if (bin === 'gh') {
      if (args.includes('POST')) {
        state.posted = JSON.parse(input).body
        if (state.losePost) {
          state.pages = [[{ user: { login: 'Guan21' }, body: state.posted }]]
          throw new Error('Transport lost')
        }
        return '{}'
      }
      return JSON.stringify(state.pages)
    }
    if (bin === 'codex') {
      if (args[0] === 'sandbox') {
        return SHA
      }
      await state.edit?.(worktree)
      return state.codexOutput ?? evidence()
    }
    if (bin === 'node' && args[0] === state.failCheck) {
      throw new Error('Offline regression')
    }
    return 'check completed\n'
  }
  return { root, worktree, calls, command, state }
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('worker execution and delivery boundaries', () => {
  it('completes bootstrap checks before the caller can start a worker', async () => {
    const root = directory()
    const calls = []
    await verifyBootstrap(root, async (bin, args) => {
      calls.push({ bin, args })
      if (args.includes('--show-toplevel')) {
        return root
      }
      if (bin === 'gh') {
        return '{"private":true}'
      }
      return ''
    })
    expect(calls.some((call) => call.args.includes('--maxWorkers=2'))).toBe(true)
    expect(calls.some((call) => call.args.includes('--check'))).toBe(true)
  })
  it('stops bootstrap on a failed check without permitting background launch', async () => {
    const root = directory()
    await expect(
      verifyBootstrap(root, async (bin, args) => {
        if (args.includes('--show-toplevel')) {
          return root
        }
        if (bin === 'gh') {
          return '{"private":true}'
        }
        if (args.includes('node_modules/vitest/vitest.mjs')) {
          throw new Error('Check failed')
        }
        return ''
      })
    ).rejects.toThrow('Check failed')
  })
  it('executes pinned QA, low-concurrency tests and the real Web checker without publication', async () => {
    const f = fixture()
    const result = await runTask(f.root, task, options, f.command)
    const { args, env } = f.calls.find((call) => call.bin === 'codex' && call.args.includes('exec'))
    expect(result.passed).toBe(true)
    expect(result.counts).toEqual({ paths: 2, tests: 1, sources: 2 })
    expect(args).toEqual([
      '--ask-for-approval',
      'never',
      'exec',
      '--json',
      '--output-schema',
      join(f.root, '.context', 'devcrew-local-codex', 'runtime', task.id, 'result-schema.json'),
      '--sandbox',
      'read-only',
      '-'
    ])
    expect(env.OMX_ROOT).toBe(join(f.root, '.context', 'devcrew-local-codex', 'runtime', task.id))
    expect(
      f.calls.find((call) => call.args.includes('node_modules/vitest/vitest.mjs')).args
    ).toContain('--maxWorkers=2')
    expect(f.calls.some((call) => call.args.includes('config/tsconfig.tc.web.json'))).toBe(true)
    expect(f.calls.some((call) => call.args.includes('push') || call.args.includes('commit'))).toBe(
      false
    )
  })

  it('records a stale pinned ref as setup failure without launching Codex', async () => {
    const f = fixture({ head: 'a'.repeat(40) })
    const result = await runTask(f.root, task, options, f.command)
    expect(result.passed).toBe(false)
    expect(result.steps[0]).toMatchObject({ name: 'setup', passed: false })
    expect(f.calls.some((call) => call.bin === 'codex')).toBe(false)
  })

  it('refuses a zero-exit blocked Codex run before deterministic QA', async () => {
    const f = fixture({ codexOutput: evidence({ command: false, status: 'blocked', sha: '' }) })
    const result = await runTask(f.root, task, options, f.command)
    expect(result.passed).toBe(false)
    expect(result.steps.at(-1)).toMatchObject({ name: 'codex-evidence', passed: false })
    expect(result.steps.some((step) => step.name === 'vitest')).toBe(false)
  })

  it('continues to reject OMX files generated inside the QA worktree', async () => {
    const f = fixture({ dirty: true, changed: ['.omx/state/session.json'] })
    const result = await runTask(f.root, task, options, f.command)
    expect(result.steps.at(-1)).toMatchObject({ name: 'source-integrity', passed: false })
  })

  it.each(['directory', 'file', 'dangling-link'])(
    'rejects ignored OMX %s state despite a clean Git status',
    async (kind) => {
      const f = fixture({
        edit(worktree) {
          const path = join(worktree, '.omx')
          if (kind === 'directory') {
            mkdirSync(path)
          } else if (kind === 'file') {
            writeFileSync(path, 'state')
          } else {
            symlinkSync(join(worktree, 'missing-state'), path, 'junction')
          }
        }
      })
      const result = await runTask(f.root, task, options, f.command)
      expect(result.passed).toBe(false)
      expect(result.steps.at(-1)).toMatchObject({ name: 'source-integrity', passed: false })
      expect(result.steps.some((step) => step.name === 'vitest')).toBe(false)
    }
  )

  it('rejects ignored OMX state created during deterministic checks', async () => {
    const f = fixture()
    f.state.intercept = (bin, args) => {
      if (bin === 'node' && args[0].includes('corporate-forbidden')) {
        mkdirSync(join(f.worktree, '.omx'))
      }
    }
    const result = await runTask(f.root, task, options, f.command)
    expect(result.passed).toBe(false)
    expect(result.steps.at(-1)).toMatchObject({ name: 'final-integrity', passed: false })
  })

  it('refuses bootstrap OMX state even when Git reports a clean worktree', async () => {
    const root = directory()
    mkdirSync(join(root, '.omx'))
    await expect(
      verifyBootstrap(root, async (bin, args) => {
        if (args.includes('--show-toplevel')) {
          return root
        }
        if (bin === 'gh') {
          return '{"private":true}'
        }
        return ''
      })
    ).rejects.toThrow('OMX state')
  })

  it('refuses ignored OMX state created during bootstrap checks', async () => {
    const root = directory()
    await expect(
      verifyBootstrap(root, async (bin, args) => {
        if (args.includes('--show-toplevel')) {
          return root
        }
        if (bin === 'gh') {
          return '{"private":true}'
        }
        if (args.includes('node_modules/oxfmt/bin/oxfmt')) {
          mkdirSync(join(root, '.omx'))
        }
        return ''
      })
    ).rejects.toThrow('OMX state')
  })

  it('runs later scanner checks after a test failure and retains FAIL', async () => {
    const f = fixture({ failCheck: 'node_modules/vitest/vitest.mjs' })
    const result = await runTask(f.root, task, options, f.command)
    expect(result.passed).toBe(false)
    expect(result.steps.find((step) => step.name === 'corp-scan').passed).toBe(true)
  })

  it('rejects changes made by a read-only inspection before validation', async () => {
    const f = fixture({ dirty: true, changed: ['src/main/example.ts'] })
    const result = await runTask(f.root, task, options, f.command)
    expect(result.steps.at(-1)).toMatchObject({ name: 'source-integrity', passed: false })
    expect(result.steps.some((step) => step.name === 'vitest')).toBe(false)
  })

  it('detects changed bytes during checks even if git status looks unchanged', async () => {
    const f = fixture()
    f.state.intercept = (bin, args) => {
      if (bin === 'node' && args[0].includes('corporate-forbidden')) {
        writeFileSync(join(f.worktree, paths[1]), 'export const value = 99\n')
      }
    }
    const result = await runTask(f.root, task, options, f.command)
    expect(result.steps.at(-1)).toMatchObject({ name: 'final-integrity', passed: false })
  })

  it('retries a lost status response without reexecuting the task or posting twice', async () => {
    const f = fixture({ losePost: true })
    await expect(runTask(f.root, task, { publish: true }, f.command)).rejects.toThrow(
      'Transport lost'
    )
    const codexCalls = f.calls.filter((call) => call.bin === 'codex').length
    f.state.losePost = false
    const result = await runTask(f.root, task, { publish: true }, f.command)
    expect(result.published).toBe(true)
    expect(f.calls.filter((call) => call.bin === 'codex')).toHaveLength(codexCalls)
    expect(f.calls.filter((call) => call.args.includes('POST'))).toHaveLength(1)
    expect(f.state.posted).not.toContain('check completed')
    expect(f.state.posted).not.toContain(f.root)
  })

  it('refuses reuse of a completed ID with changed task contents', async () => {
    const f = fixture()
    await runTask(f.root, task, options, f.command)
    await expect(
      runTask(f.root, { ...task, goal: 'Different authorized goal' }, options, f.command)
    ).rejects.toThrow('cannot be reused')
  })

  it('refuses a cached legacy PASS without successful command evidence', async () => {
    const f = fixture()
    const result = await runTask(f.root, task, options, f.command)
    delete result.codex
    writeFileSync(
      join(f.root, '.context', 'devcrew-local-codex', `${task.id}.json`),
      JSON.stringify(result)
    )
    await expect(runTask(f.root, task, options, f.command)).rejects.toThrow(
      'lacks command evidence'
    )
  })

  it('fails before worktree creation when publication was not enabled locally', async () => {
    const f = fixture()
    const result = await runTask(
      f.root,
      { ...task, mode: 'repair', files: [paths[1]], publish: true },
      options,
      f.command
    )
    expect(result.passed).toBe(false)
    expect(f.calls).toHaveLength(0)
  })

  it('refuses a second worker instance on the same repository', () => {
    const root = directory()
    acquireWorkerLock(root)
    expect(() => acquireWorkerLock(root)).toThrow()
  })

  it('does not mistake an unrelated comment for acknowledged status delivery', async () => {
    const f = fixture({ pages: [[{ user: { login: 'attacker' }, body: 'PASS' }]] })
    const report = {
      id: task.id,
      sha: SHA,
      passed: false,
      steps: [{ name: 'setup', passed: false }]
    }
    await publishReport(report, join(f.root, 'report.json'), f.command)
    expect(f.state.posted).toContain('Failed steps: setup')
    expect(f.state.posted).toContain('Result: FAIL')
  })
})

describe('Codex invocation evidence and per-task runtime state', () => {
  it('accepts a completed turn with successful command evidence and the expected HEAD', () => {
    expect(requireCodexEvidence(evidence(), SHA)).toEqual({ successfulCommands: 1, headSha: SHA })
  })
  it.each([
    '',
    'BLOCKED: ShellExecuteExW 1223',
    '{}',
    evidence({ command: false }),
    evidence({ status: 'blocked' }),
    evidence({ sha: 'a'.repeat(40) }),
    `${evidence()}\n${JSON.stringify({ type: 'turn.failed' })}`,
    `${evidence()}\n${JSON.stringify({ type: 'error' })}`
  ])('rejects absent, malformed, blocked or failed execution evidence %#', (output) => {
    expect(() => requireCodexEvidence(output, SHA)).toThrow()
  })
  it('creates distinct OMX roots outside task worktrees without changing process environment', () => {
    const root = directory()
    const prior = process.env.OMX_ROOT
    const first = createCodexContext(root, 'first-task')
    const second = createCodexContext(root, 'second-task')
    expect(first.env.OMX_ROOT).not.toBe(second.env.OMX_ROOT)
    expect(first.env.OMX_ROOT).not.toContain('worktrees')
    expect(first.env.OMX_TEAM_STATE_ROOT).toBeUndefined()
    expect(process.env.OMX_ROOT).toBe(prior)
  })
})

it('shares one worker lock between real linked Git worktrees', async () => {
  const root = directory()
  const repository = join(root, 'repository')
  const linked = join(root, 'linked')
  const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
  await command('git', ['init', repository])
  writeFileSync(join(repository, 'source.txt'), 'fixture\n')
  await command('git', ['-C', repository, 'add', '--', 'source.txt'])
  await command('git', [
    '-C',
    repository,
    '-c',
    'user.name=Worker test',
    '-c',
    'user.email=worker@example.invalid',
    'commit',
    '--no-gpg-sign',
    '-m',
    'Lock fixture'
  ])
  await command('git', ['-C', repository, 'worktree', 'add', '--detach', linked, 'HEAD'])
  const primaryLock = await workerLockDirectory(repository, command)
  const linkedLock = await workerLockDirectory(linked, command)
  expect(primaryLock).toBe(linkedLock)
  acquireWorkerLock(primaryLock)
  expect(() => acquireWorkerLock(linkedLock)).toThrow()
})

describe('explicit Draft publication contract', () => {
  it('refuses to fingerprint a source path outside the worktree', async () => {
    const root = directory()
    const worktree = join(root, 'worktree')
    mkdirSync(worktree)
    writeFileSync(join(root, 'outside.ts'), 'not worktree content')
    await expect(sourceFingerprint(worktree, ['../outside.ts'])).rejects.toThrow(
      'inside the worktree'
    )
  })
  it.each(['fix/path..escape', 'fix/foo//bar', 'fix/foo.lock', 'fix/foo/'])(
    'rejects unsafe git ref %s',
    (branch) => {
      expect(() => parseTrustedTask(comment({ ...task, branch }))).toThrow()
    }
  )
  it.each([
    '.github/workflows/run.yml',
    'config/scripts/check.mjs',
    'src/main/../token.ts',
    'src/main//bad.ts'
  ])('rejects protected or ambiguous publication path %s', (path) => {
    expect(() =>
      parseTrustedTask(comment({ ...task, mode: 'repair', publish: true, files: [path] }))
    ).toThrow()
  })
  it('requires both repair mode and an exact nonempty source allowlist', () => {
    expect(() => parseTrustedTask(comment({ ...task, publish: true, files: paths }))).toThrow()
    expect(() =>
      parseTrustedTask(comment({ ...task, mode: 'repair', publish: true, files: [] }))
    ).toThrow()
    expect(
      parseTrustedTask(comment({ ...task, mode: 'repair', publish: true, files: paths })).files
    ).toEqual(paths)
  })
  it('accepts task filtering and rejects a missing task ID', () => {
    expect(
      parseOptions(['--watch', '--publish-status', '--publish-drafts', '--task-id', task.id])
    ).toEqual({ mode: '--watch', publish: true, drafts: true, taskId: task.id })
    expect(() => parseOptions(['--once', '--task-id'])).toThrow()
  })

  function publisher({ tamper = false, privateRepo = true, extra = false } = {}) {
    const root = directory()
    vi.stubEnv('XDG_CONFIG_HOME', join(root, '.context', 'hook-config'))
    mkdirSync(join(root, 'src/main'), { recursive: true })
    writeFileSync(join(root, paths[1]), 'export const value = 1\n')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { prepare: 'husky' } }))
    mkdirSync(join(root, '.husky'), { recursive: true })
    writeFileSync(join(root, '.husky/pre-commit'), 'fixture hook\n')
    const calls = []
    let committed = false
    const command = async (bin, args, cwd, input, timeout, env) => {
      calls.push({ bin, args })
      if (bin === 'corepack') {
        for (const path of ['.husky/_/pre-commit', '.husky/_/h']) {
          writeFileSync(join(root, path), 'fixture hook\n')
        }
        return ''
      }
      if (bin === 'gh') {
        return args[0] === 'pr'
          ? 'https://github.com/Guan21/devcrew-private/pull/123\n'
          : JSON.stringify({ full_name: 'Guan21/devcrew-private', private: privateRepo })
      }
      const op = args[2]
      if (op === 'config') {
        return '.husky/_\n'
      }
      if (op === 'diff') {
        return `${extra ? 'config/package.json' : paths[1]}\0`
      }
      if (op === 'remote') {
        return 'git@github.com:Guan21/devcrew-private.git\n'
      }
      if (op === 'write-tree') {
        return 'validated-tree'
      }
      if (op === 'commit') {
        writeFileSync(
          env.GIT_TRACE2_EVENT,
          [
            {
              event: 'child_start',
              sid: 'fixture',
              child_id: 0,
              child_class: 'hook',
              hook_name: 'pre-commit',
              argv: ['.husky/_/pre-commit']
            },
            { event: 'child_exit', sid: 'fixture', child_id: 0, code: 0 }
          ]
            .map((event) => JSON.stringify(event))
            .join('\n')
        )
        committed = true
        if (tamper) {
          writeFileSync(join(root, paths[1]), 'changed by hook')
        }
        return ''
      }
      if (op === 'rev-parse') {
        return args[3] === 'HEAD^{tree}'
          ? 'validated-tree'
          : args[3] === 'HEAD^' || !committed
            ? SHA
            : 'a'.repeat(40)
      }
      if (op === 'ls-remote') {
        return args.at(-1).includes(task.branch) ? `${SHA}\trefs/heads/${task.branch}\n` : ''
      }
      return ''
    }
    return { root, calls, command }
  }
  it('commits only allowlisted paths and creates an explicit Draft after checks', async () => {
    const f = publisher()
    const fingerprint = await sourceFingerprint(f.root, [paths[1]])
    const result = await publishDraft(
      { ...task, mode: 'repair', publish: true, files: [paths[1]] },
      f.root,
      f.command,
      fingerprint,
      [paths[1]]
    )
    expect(result).toMatch(/\/pull\/123$/)
    expect(f.calls.find((call) => call.args.includes('add')).args.slice(3)).toEqual([
      '--',
      paths[1]
    ])
    expect(f.calls.find((call) => call.bin === 'gh' && call.args[0] === 'pr').args).toContain(
      '--draft'
    )
    expect(
      f.calls.some((call) => call.args.includes('--force') || call.args.includes('merge'))
    ).toBe(false)
  })
  it.each([{ tamper: true }, { privateRepo: false }, { extra: true }])(
    'never pushes on hook drift, wrong visibility or staged out-of-scope edits: %j',
    async (settings) => {
      const f = publisher(settings)
      const fingerprint = await sourceFingerprint(f.root, [paths[1]])
      await expect(
        publishDraft(
          { ...task, mode: 'repair', publish: true, files: [paths[1]] },
          f.root,
          f.command,
          fingerprint,
          [paths[1]]
        )
      ).rejects.toThrow()
      expect(f.calls.some((call) => call.args.includes('push'))).toBe(false)
    }
  )
})

it('uses the existing process runner for literal argv and stdin without a shell', async () => {
  const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
  const literal = 'spaces & | $(not-a-command) 日本語'
  const output = await command(
    'node',
    [
      '-e',
      'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(JSON.stringify([process.argv[1],s])))',
      literal
    ],
    undefined,
    'multi\nline input'
  )
  expect(JSON.parse(output)).toEqual([literal, 'multi\nline input'])
})

it.runIf(process.platform === 'win32')(
  'checks out Windows task paths beyond MAX_PATH',
  async () => {
    const root = directory()
    const repository = join(root, 'repository')
    const worktree = join(root, 'worktrees', 'nested-worktree-'.repeat(8))
    const source = join('nested', ...Array(14).fill('segment'), 'file.ts')
    const command = await createCommandRunner(resolve(import.meta.dirname, '../..'))
    await command('git', ['init', repository])
    mkdirSync(join(repository, 'nested', ...Array(14).fill('segment')), { recursive: true })
    writeFileSync(join(repository, source), 'export const value = 1\n')
    await command('git', ['-C', repository, 'add', '--', source])
    await command('git', [
      '-C',
      repository,
      '-c',
      'user.name=Worker test',
      '-c',
      'user.email=worker@example.invalid',
      'commit',
      '--no-gpg-sign',
      '-m',
      'Exercise native task checkout'
    ])
    expect(join(worktree, source).length).toBeGreaterThan(260)
    await command('git', ['-C', repository, 'worktree', 'add', '--detach', worktree, 'HEAD'])
    expect(await command('git', ['-C', worktree, 'status', '--porcelain'])).toBe('')
  }
)
