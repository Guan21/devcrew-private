import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runTask } from './devcrew-local-codex-worker.mjs'
import { publishReport } from './devcrew-local-codex-runtime.mjs'

const roots = []
const sha = 'a'.repeat(40)
const options = { publish: false, drafts: false }
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
function fixture(mode, preflight = async () => `${sha}\n`) {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-sandbox-'))
  roots.push(root)
  const task = {
    id: `sandbox-${mode}`,
    branch: 'review/source',
    sha,
    mode,
    goal: 'Inspect source.'
  }
  const worktree = join(root, '.context/devcrew-local-codex/worktrees', task.id)
  const calls = []
  const command = async (bin, args, cwd, input, timeout, env) => {
    calls.push({ bin, args, cwd, input, timeout, env })
    if (bin === 'git' && args[0] === 'worktree') {
      mkdirSync(worktree, { recursive: true })
    }
    if (bin === 'git' && args.includes('rev-parse')) {
      return sha
    }
    if (bin === 'codex') {
      if (args[0] === 'sandbox') {
        return preflight()
      }
      throw new Error('Stop after observing the model launch')
    }
    return ''
  }
  return { root, task, worktree, calls, command }
}

describe.runIf(process.platform === 'win32')('parent-owned native sandbox preparation', () => {
  it('also preserves transport metadata from setup commands outside timed steps', async () => {
    const f = fixture('qa')
    const localProcess = { exitCode: 128, timedOut: false, outputTruncated: false }
    const report = await runTask(f.root, f.task, options, async () => {
      throw Object.assign(new Error('Command failed: git'), { localProcess })
    })
    expect(report.steps).toEqual([
      expect.objectContaining({ name: 'setup', passed: false, process: localProcess })
    ])
  })
  it('persists failure metadata and timings locally without replay or raw publication', async () => {
    const f = fixture('qa')
    const localProcess = {
      exitCode: 1,
      signal: null,
      timedOut: false,
      outputTruncated: false,
      elapsedMs: 12,
      spawnErrorCode: null
    }
    let calls = 0
    const command = async (bin, args, ...rest) => {
      calls++
      if (bin === 'codex' && args.includes('exec')) {
        throw Object.assign(new Error('Command failed: codex'), {
          localOutput: 'private failure output',
          localProcess
        })
      }
      return f.command(bin, args, ...rest)
    }
    const report = await runTask(f.root, f.task, options, command)
    expect(report.passed).toBe(false)
    expect(report.steps.at(-1)).toMatchObject({
      name: 'codex',
      passed: false,
      process: localProcess
    })
    for (const step of report.steps) {
      expect(Date.parse(step.endedAt)).toBeGreaterThanOrEqual(Date.parse(step.startedAt))
      expect(step.elapsedMs).toBeGreaterThanOrEqual(0)
    }
    const file = join(f.root, '.context/devcrew-local-codex', `${f.task.id}.json`)
    expect(JSON.parse(readFileSync(file, 'utf8')).steps.at(-1).process).toEqual(localProcess)
    const before = calls
    await runTask(f.root, f.task, options, command)
    expect(calls).toBe(before)
    let posted
    await publishReport(report, file, async (_bin, args, _cwd, input) => {
      if (args.includes('POST')) {
        posted = JSON.parse(input).body
      }
      return '[[]]'
    })
    expect(posted).toContain('Failed steps: codex')
    expect(posted).not.toContain('private failure output')
    expect(posted).not.toContain('spawnErrorCode')
  })
  it.each([
    ['qa', ':read-only'],
    ['repair', ':workspace']
  ])(
    'prepares %s sandbox under managed policy before the model with the same context',
    async (mode, profile) => {
      const f = fixture(mode)
      const result = await runTask(f.root, f.task, options, f.command)
      const preflight = f.calls.find((call) => call.bin === 'codex' && call.args[0] === 'sandbox')
      const model = f.calls.find((call) => call.bin === 'codex' && call.args.includes('exec'))
      expect(preflight?.args).toEqual([
        'sandbox',
        '--permission-profile',
        profile,
        '--include-managed-config',
        '--cd',
        f.worktree,
        '--',
        'git',
        '-c',
        'core.longpaths=true',
        'rev-parse',
        'HEAD'
      ])
      expect(preflight.cwd).toBe(f.worktree)
      expect(preflight.timeout).toBe(70 * 60_000)
      expect(preflight.input).toBeUndefined()
      expect(preflight.env).toEqual(model.env)
      expect(preflight.env).toMatchObject({ OMX_TEAM_STATE_ROOT: undefined })
      expect(preflight.env.OMX_ROOT).toBe(
        join(f.root, '.context/devcrew-local-codex/runtime', f.task.id)
      )
      expect(f.calls.indexOf(preflight)).toBeGreaterThan(
        f.calls.findIndex((call) => call.bin === 'corepack')
      )
      expect(f.calls.indexOf(preflight)).toBeLessThan(f.calls.indexOf(model))
      expect(result.steps.find((step) => step.name === 'sandbox-preflight')).toMatchObject({
        passed: true
      })
      expect(model.input).toContain('one command at a time')
    }
  )

  it('waits for preparation to finish rather than launching the model in parallel', async () => {
    let release
    const f = fixture(
      'repair',
      () =>
        new Promise((done) => {
          release = done
        })
    )
    const running = runTask(f.root, f.task, options, f.command)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(f.calls.some((call) => call.bin === 'codex' && call.args.includes('exec'))).toBe(false)
    release(sha)
    await running
    expect(f.calls.some((call) => call.bin === 'codex' && call.args.includes('exec'))).toBe(true)
  })

  it.each(['command failure', 'wrong HEAD'])('blocks the model after %s', async (kind) => {
    const f = fixture('qa', async () => {
      if (kind === 'command failure') {
        throw new Error('Native setup denied')
      }
      return 'b'.repeat(40)
    })
    const result = await runTask(f.root, f.task, options, f.command)
    expect(result.passed).toBe(false)
    expect(result.steps.at(-1)).toMatchObject({ name: 'sandbox-preflight', passed: false })
    expect(f.calls.some((call) => call.bin === 'codex' && call.args.includes('exec'))).toBe(false)
  })
})
