import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  parseOptions,
  parseTrustedTask,
  runTask,
  selectPendingTasks
} from './devcrew-local-codex-worker.mjs'

const task = {
  branch: 'fix/116-g2c6-add-repo-prepublication-feature-off',
  goal: 'Inspect and validate the offline G2 selected-PR regression tests.',
  id: 'g2-offline-qa-pilot',
  mode: 'qa',
  sha: '2c03e814773c5c653dffe15b3298e26dfad6af8a'
}

function ownerComment(fields = task, options = {}) {
  return {
    user: { login: 'Guan21' },
    author_association: 'OWNER',
    body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(fields)}`,
    ...options
  }
}

describe('local Codex worker task boundaries', () => {
  it('accepts exact owner-authored immutable SHA task', () => {
    expect(parseTrustedTask(ownerComment())).toEqual(task)
  })
  it('admits scoped deferred development only with explicit nonpublication and pinned worker', () => {
    const local = {
      ...task,
      workerSha: 'b'.repeat(40),
      typecheck: 'deferred',
      publish: false,
      files: ['src/shared/example.ts', 'src/shared/example.test.ts']
    }
    expect(parseTrustedTask(ownerComment(local))).toEqual(local)
    expect(parseTrustedTask(ownerComment({ ...local, mode: 'repair' }))).toEqual({
      ...local,
      mode: 'repair'
    })
    for (const change of [
      { publish: true },
      { workerSha: undefined },
      { files: [] },
      { files: ['package.json'] },
      { mode: 'diagnose' }
    ]) {
      expect(() => parseTrustedTask(ownerComment({ ...local, ...change }))).toThrow()
    }
    expect(() => parseOptions(['--watch', '--local-only', '--dedicated-ci'])).toThrow()
    expect(() => parseOptions(['--watch', '--local-only', '--publish-drafts'])).toThrow()
    expect(parseOptions(['--watch', '--local-only'])).toMatchObject({ localOnly: true })
  })

  it('requires pinned Worker and explicit publication scope for isolated CI', () => {
    const remote = { ...task, workerSha: 'a'.repeat(40), typecheck: 'isolated-ci' }
    expect(parseTrustedTask(ownerComment(remote))).toEqual(remote)
    expect(() => parseTrustedTask(ownerComment({ ...task, typecheck: 'isolated-ci' }))).toThrow()
    expect(() => parseTrustedTask(ownerComment({ ...remote, mode: 'repair' }))).toThrow()
    expect(() => parseTrustedTask(ownerComment({ ...remote, typecheck: 'skip' }))).toThrow()
    const repair = {
      ...remote,
      mode: 'repair',
      publish: true,
      files: ['src/shared/fixture.ts']
    }
    expect(parseTrustedTask(ownerComment(repair))).toEqual(repair)
  })

  it('admits isolated CI only when a single task is explicitly supervised', async () => {
    expect(() => parseOptions(['--watch', '--allow-isolated-ci', '--task-id', task.id])).toThrow()
    expect(() => parseOptions(['--once', '--allow-isolated-ci'])).toThrow()
    expect(parseOptions(['--once', '--allow-isolated-ci', '--task-id', task.id])).toMatchObject({
      allowIsolatedCi: true,
      taskId: task.id
    })
    const command = vi.fn()
    await expect(
      runTask('unused', { ...task, typecheck: 'isolated-ci' }, {}, command)
    ).rejects.toThrow('supervised execution')
    expect(command).not.toHaveBeenCalled()
  })
  it('can request dedicated CI watch mode while retaining the supervised legacy option', () => {
    expect(
      parseOptions(['--watch', '--dedicated-ci', '--publish-status', '--publish-drafts'])
    ).toMatchObject({ mode: '--watch', dedicatedCi: true, publish: true, drafts: true })
    expect(() => parseOptions(['--watch', '--allow-isolated-ci'])).toThrow()
  })

  it('ignores nonowner, nonowner association and ordinary issue comments', () => {
    expect(parseTrustedTask(ownerComment(task, { user: { login: 'attacker' } }))).toBeNull()
    expect(parseTrustedTask(ownerComment(task, { author_association: 'CONTRIBUTOR' }))).toBeNull()
    expect(parseTrustedTask(ownerComment(task, { body: 'Please run everything' }))).toBeNull()
  })

  it('rejects unsafe branches, unsupported modes, mutable refs and malformed tasks', () => {
    for (const change of [
      { branch: 'main' },
      { branch: 'company-work' },
      { branch: '../work' },
      { sha: 'HEAD' },
      { mode: 'deploy' },
      { id: '../escape' },
      { goal: 'short' },
      { extra: 'unexpected' }
    ]) {
      expect(() => parseTrustedTask(ownerComment({ ...task, ...change }))).toThrow()
    }
    expect(() =>
      parseTrustedTask(
        ownerComment(task, {
          body: 'DEVCREW_LOCAL_CODEX_TASK_V1\n{'
        })
      )
    ).toThrow()
  })

  it('deduplicates task IDs and avoids replay after a recorded result', () => {
    const duplicate = ownerComment(task)
    const another = ownerComment({ ...task, id: 'second-pilot-task' })
    expect(
      selectPendingTasks([duplicate, duplicate, another], new Set()).map((value) => value.id)
    ).toEqual([task.id, 'second-pilot-task'])
    expect(
      selectPendingTasks([duplicate, another], new Set([task.id])).map((value) => value.id)
    ).toEqual(['second-pilot-task'])
  })

  it('rejects excessively long task text and missing source SHA', () => {
    expect(() => parseTrustedTask(ownerComment({ ...task, sha: '' }))).toThrow()
    expect(() =>
      parseTrustedTask(
        ownerComment(task, { body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${' '.repeat(7100)}` })
      )
    ).toThrow()
  })
})

describe('serial parent Electron prerequisite', () => {
  const installer = 'config/scripts/install-electron-package-binary.mjs'
  function fixture(initialize) {
    const root = mkdtempSync(join(tmpdir(), 'devcrew-electron-prerequisite-'))
    const reviewedInstaller = join(root, installer)
    const worktree = join(root, '.context', 'devcrew-local-codex', 'worktrees', task.id)
    const calls = []
    const command = async (bin, args, cwd) => {
      calls.push({ bin, args, cwd })
      if (bin === 'git' && args.includes('rev-parse')) {
        return task.sha
      }
      if (bin === 'node' && args[0] === reviewedInstaller) {
        return initialize()
      }
      if (bin === 'codex') {
        throw new Error('Stop fixture before sandbox or model execution')
      }
      return ''
    }
    return { root, reviewedInstaller, worktree, calls, command }
  }

  it('awaits initialization after frozen install and before sandbox, model or QA', async () => {
    let release
    const initialized = new Promise((resolve) => {
      release = resolve
    })
    const f = fixture(() => initialized)
    const pending = runTask(f.root, task, {}, f.command)
    try {
      await vi.waitFor(() => {
        expect(f.calls.some((call) => call.args[0] === f.reviewedInstaller)).toBe(true)
      })
      const install = f.calls.find((call) => call.bin === 'corepack')
      expect(install.args).toContain('--frozen-lockfile')
      expect(install.args).toContain('--ignore-scripts')
      expect(f.calls.some((call) => call.bin === 'codex')).toBe(false)
      expect(f.calls.filter((call) => call.bin === 'node').map((call) => call.args)).toEqual([
        [f.reviewedInstaller, '--project-dir', f.worktree]
      ])
      expect(f.calls.find((call) => call.args[0] === f.reviewedInstaller).cwd).toBe(f.worktree)
      release('Electron package verified\n')
      const result = await pending
      expect(result.steps.slice(0, 2).map((step) => [step.name, step.passed])).toEqual([
        ['install', true],
        ['electron-package', true]
      ])
      expect(f.calls.filter((call) => call.bin === 'codex')).toHaveLength(1)
    } finally {
      release('Electron package verified\n')
      await pending
      rmSync(f.root, { recursive: true, force: true })
    }
  })

  it.each(['qa', 'repair'])(
    'blocks %s before model, QA or publication on initialization failure',
    async (mode) => {
      const f = fixture(() => {
        throw new Error('Electron package unavailable')
      })
      try {
        const input =
          mode === 'repair'
            ? { ...task, mode, files: ['src/main/example.ts'], publish: true }
            : task
        const result = await runTask(f.root, input, { drafts: true }, f.command)
        expect(result.passed).toBe(false)
        expect(result.steps.map((step) => [step.name, step.passed])).toEqual([
          ['install', true],
          ['electron-package', false]
        ])
        expect(result.steps.at(-1).output).toContain('Electron package unavailable')
        expect(f.calls.some((call) => call.bin === 'codex' || call.bin === 'gh')).toBe(false)
        expect(f.calls.filter((call) => call.bin === 'node').map((call) => call.args)).toEqual([
          [f.reviewedInstaller, '--project-dir', f.worktree]
        ])
        expect(
          f.calls.some((call) => call.args.includes('push') || call.args.includes('commit'))
        ).toBe(false)
      } finally {
        rmSync(f.root, { recursive: true, force: true })
      }
    }
  )
})
