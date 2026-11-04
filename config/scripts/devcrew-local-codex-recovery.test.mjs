import { mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { recoverModel, diagnoseCompletedTask } from './devcrew-local-codex-recovery.mjs'
import { retryableBeforeTools } from './devcrew-local-codex-failure.mjs'
import { executeJournaledTask } from './devcrew-local-codex-journal.mjs'
import { parseTrustedTask, runTask } from './devcrew-local-codex-worker.mjs'
import { createCodexContext, requireCodexEvidence } from './devcrew-local-codex-execution.mjs'
import { auditReceiptLines, validateAudit } from './devcrew-local-codex-audit.mjs'
import { publishReport, createCommandRunner } from './devcrew-local-codex-runtime.mjs'
import { verifyBootstrap } from './devcrew-local-codex-bootstrap.mjs'

const roots = []
const sha = 'a'.repeat(40)
const workerSha = 'b'.repeat(40)
const directory = () => {
  const root = mkdtempSync(join(tmpdir(), 'worker-recovery-'))
  roots.push(root)
  return root
}
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))
const failure = (kind = 'capacity', retry = true) =>
  Object.assign(new Error('codex failed'), {
    localProcess: { failureKind: kind, retryBeforeTools: retry, exitCode: 1 }
  })
function recoveryOptions() {
  let clock = 0
  const records = []
  return {
    records,
    now: () => clock,
    wait: vi.fn(async (ms) => {
      clock += ms
    }),
    beforeRetry: vi.fn(async () => {}),
    record: async (r) => {
      records.push(r)
    }
  }
}
describe('bounded in-task recovery', () => {
  it.each([false, true])(
    'integrates durable attempts and source-drift blocking (%s) into the actual task runner',
    async (drift) => {
      const root = directory()
      const task = {
        id: 'runner-recovery',
        branch: 'review/source',
        sha,
        workerSha,
        mode: 'qa',
        goal: 'Inspect the pinned source.'
      }
      const worktree = join(root, '.context/devcrew-local-codex/worktrees', task.id)
      let models = 0
      const command = async (bin, args, cwd) => {
        if (bin === 'git' && args[0] === 'worktree') {
          mkdirSync(worktree, { recursive: true })
        }
        if (bin === 'git' && args.includes('rev-parse')) {
          return cwd === root ? workerSha : sha
        }
        if (bin === 'git' && args.includes('status') && drift && models > 0) {
          return ' M src/changed.ts'
        }
        if (bin === 'codex' && args[0] === 'sandbox') {
          return sha
        }
        if (bin === 'codex' && args.includes('exec')) {
          models++
          if (models === 1) {
            throw failure()
          }
          return [
            {
              type: 'item.completed',
              item: { type: 'command_execution', status: 'completed', exit_code: 0 }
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
            .map(JSON.stringify)
            .join('\n')
        }
        return ''
      }
      vi.useFakeTimers()
      try {
        const running = runTask(root, task, { workerSha, publish: false }, command)
        await vi.waitFor(() => expect(models).toBe(1))
        const local = JSON.parse(
          readFileSync(join(root, '.context/devcrew-local-codex', `${task.id}.json`), 'utf8')
        )
        expect(local.recovery[0]).toMatchObject({ attempt: 1, state: 'started' })
        await vi.advanceTimersByTimeAsync(60000)
        const result = await running
        expect(result.passed).toBe(!drift)
        expect(models).toBe(drift ? 1 : 2)
      } finally {
        vi.useRealTimers()
      }
    }
  )
  it.skipIf(process.platform === 'win32')(
    'derives retry eligibility from the actual process transport output',
    async () => {
      const root = directory()
      const executable = join(root, 'codex')
      const event = JSON.stringify({
        type: 'turn.failed',
        error: { message: 'Selected model is at capacity' }
      })
      writeFileSync(
        executable,
        `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(event)});process.exitCode=1;\n`,
        { mode: 0o700 }
      )
      const command = await createCommandRunner(join(import.meta.dirname, '../..'), {
        ...process.env,
        PATH: root
      })
      const error = await command('codex', ['exec']).catch((value) => value)
      expect(error.localProcess).toMatchObject({
        failureKind: 'capacity',
        retryBeforeTools: true,
        exitCode: 1,
        timedOut: false,
        outputTruncated: false
      })
    }
  )
  it('recovers only before tools, keeps attempts and rechecks identity', async () => {
    const opts = recoveryOptions()
    let calls = 0
    const output = await recoverModel(async () => {
      if (++calls < 3) {
        throw failure()
      }
      return 'successful original output'
    }, opts)
    expect(output).toBe('successful original output')
    expect(opts.wait.mock.calls).toEqual([[60000], [300000]])
    expect(opts.beforeRetry).toHaveBeenCalledTimes(2)
    expect(opts.records.map((r) => r.state)).toEqual([
      'started',
      'failed',
      'started',
      'failed',
      'started',
      'completed'
    ])
  })
  it('stops after three attempts and does not reset the total timeout budget', async () => {
    const opts = recoveryOptions()
    const budgets = []
    await expect(
      recoverModel(async (budget) => {
        budgets.push(budget)
        throw failure()
      }, opts)
    ).rejects.toThrow('codex failed')
    expect(budgets).toEqual([4200000, 4140000, 3840000])
    expect(opts.wait).toHaveBeenCalledTimes(2)
  })
  it.each(['quota', 'authentication', 'timeout', 'output-limit', 'spawn', 'unknown'])(
    'does not retry %s',
    async (kind) => {
      const opts = recoveryOptions()
      await expect(
        recoverModel(async () => {
          throw failure(kind)
        }, opts)
      ).rejects.toThrow()
      expect(opts.wait).not.toHaveBeenCalled()
    }
  )
  it('does not retry uncertain tool state, insufficient budget or failed identity checks', async () => {
    const opts = recoveryOptions()
    await expect(
      recoverModel(async () => {
        throw failure('capacity', false)
      }, opts)
    ).rejects.toThrow()
    expect(opts.wait).not.toHaveBeenCalled()
    await expect(
      recoverModel(
        async () => {
          throw failure()
        },
        { ...opts, budgetMs: 50000 }
      )
    ).rejects.toThrow()
    opts.beforeRetry.mockRejectedValue(new Error('source drift'))
    const run = vi.fn(async () => {
      throw failure()
    })
    await expect(recoverModel(run, opts)).rejects.toThrow('source drift')
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('requires complete structured pre-tool evidence; rejects any started item or unknown event', () => {
    const terminal = JSON.stringify({
      type: 'turn.failed',
      error: { message: 'Selected model is at capacity' }
    })
    expect(retryableBeforeTools(terminal, {})).toBe(true)
    for (const prefix of [
      'partial',
      JSON.stringify({ type: 'item.started', item: { type: 'command_execution' } }),
      JSON.stringify({ type: 'new.unknown.event' })
    ]) {
      expect(retryableBeforeTools(`${prefix}\n${terminal}`, {})).toBe(false)
    }
    expect(retryableBeforeTools(terminal, { timedOut: true })).toBe(false)
  })
})

describe('parent-only diagnosis', () => {
  const sourceTask = {
    id: 'failed-product',
    sha,
    mode: 'qa',
    branch: 'review/source',
    goal: 'Inspect source code.'
  }
  async function fixture(step = {}) {
    const root = directory()
    const shared = join(root, 'devcrew-local-codex')
    const report = {
      version: 2,
      id: sourceTask.id,
      task: JSON.stringify(sourceTask),
      sha,
      workerSha,
      passed: false,
      published: true,
      steps: [
        {
          name: 'codex',
          passed: false,
          output: JSON.stringify({
            type: 'turn.failed',
            error: { message: 'You hit your usage limit; PRIVATE' }
          }),
          process: { exitCode: 1, timedOut: false, outputTruncated: false, elapsedMs: 22 },
          ...step
        }
      ]
    }
    await executeJournaledTask(shared, sourceTask, workerSha, async () => report)
    return { root, shared }
  }
  it('preserves the full-output category when diagnosing a shortened tail without changing report bytes', async () => {
    const { shared } = await fixture({
      output: 'only the retained final tail; provider event no longer present',
      process: {
        failureKind: 'capacity',
        exitCode: 1,
        timedOut: false,
        outputTruncated: false,
        elapsedMs: 22
      }
    })
    const path = join(shared, 'reports', `${sourceTask.id}.json`)
    const before = readFileSync(path)
    const diagnosis = diagnoseCompletedTask(shared, sourceTask.id, sha)
    expect(diagnosis.steps[0].process).toMatchObject({ failureKind: 'capacity', exitCode: 1 })
    expect(readFileSync(path)).toEqual(before)
  })
  it.each([undefined, null, 'invalid', 'task-mismatch'])(
    'rejects missing, malformed or conflicting historical Worker identity (%s)',
    async (identity) => {
      const { shared } = await fixture()
      for (const kind of ['claims', 'reports']) {
        const path = join(shared, kind, `${sourceTask.id}.json`)
        const value = JSON.parse(readFileSync(path, 'utf8'))
        if (identity === 'task-mismatch') {
          value.task = JSON.stringify({ ...sourceTask, workerSha: 'c'.repeat(40) })
        } else {
          value.workerSha = identity
        }
        writeFileSync(path, JSON.stringify(value))
      }
      expect(() => diagnoseCompletedTask(shared, sourceTask.id, sha)).toThrow()
    }
  )
  it('diagnoses an immutable failed report without running Codex, install or source commands', async () => {
    const { root, shared } = await fixture()
    const before = readFileSync(join(shared, 'reports/failed-product.json'), 'utf8')
    const task = {
      ...sourceTask,
      id: 'diagnose-product',
      mode: 'diagnose',
      workerSha,
      targetTaskId: sourceTask.id
    }
    const command = vi.fn(async (bin, args) => {
      expect(bin).toBe('git')
      expect(args).toEqual(['rev-parse', '--git-common-dir'])
      return '.'
    })
    expect(diagnoseCompletedTask(shared, sourceTask.id, sha).steps[0].process.failureKind).toBe(
      'quota'
    )
    const mismatched = await runTask(
      root,
      { ...task, id: 'diagnose-mismatch' },
      { workerSha: 'c'.repeat(40), publish: false },
      command
    )
    expect(mismatched.passed).toBe(false)
    expect(command).not.toHaveBeenCalled()
    const success = await runTask(root, task, { workerSha, publish: false }, command)
    expect(success.passed).toBe(true)
    expect(command).toHaveBeenCalledTimes(1)
    let body
    await publishReport(
      success,
      join(root, 'diagnostic-result.json'),
      async (_bin, args, _cwd, input) => {
        if (args.includes('POST')) {
          body = JSON.parse(input).body
          return ''
        }
        return '[[]]'
      }
    )
    expect(body).toContain('Failure classification: quota')
    expect(body).toContain('target remains failed')
    expect(body).not.toContain('PRIVATE')
    expect(readFileSync(join(shared, 'reports/failed-product.json'), 'utf8')).toBe(before)
    expect(() => diagnoseCompletedTask(shared, sourceTask.id, 'c'.repeat(40))).toThrow()
    expect(() => diagnoseCompletedTask(shared, '../escape', sha)).toThrow()
  })
  it.skipIf(process.platform === 'win32')(
    'rejects symlink reports and never diagnoses a different journal identity',
    async () => {
      const { root, shared } = await fixture()
      const path = join(shared, 'reports/failed-product.json')
      const original = readFileSync(path, 'utf8')
      rmSync(path)
      symlinkSync(join(root, 'unrelated'), path)
      expect(() => diagnoseCompletedTask(shared, sourceTask.id, sha)).toThrow()
      expect(original).toContain('PRIVATE')
    }
  )
  it('accepts owner-bound diagnosis/audit tasks and rejects traversal or mixed capabilities', () => {
    const comment = (task) => ({
      user: { login: 'Guan21' },
      author_association: 'OWNER',
      body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(task)}`
    })
    expect(
      parseTrustedTask(
        comment({
          ...sourceTask,
          mode: 'diagnose',
          id: 'diagnostic-one',
          targetTaskId: sourceTask.id,
          workerSha
        })
      ).mode
    ).toBe('diagnose')
    expect(
      parseTrustedTask(comment({ ...sourceTask, workerSha, resultFormat: 'audit' })).resultFormat
    ).toBe('audit')
    for (const change of [
      { targetTaskId: '../escape' },
      { targetTaskId: 123 },
      { targetTaskId: sourceTask.id, workerSha: undefined }
    ]) {
      expect(() =>
        parseTrustedTask(
          comment({ ...sourceTask, mode: 'diagnose', id: 'diagnostic-one', workerSha, ...change })
        )
      ).toThrow()
    }
    expect(() =>
      parseTrustedTask(comment({ ...sourceTask, mode: 'repair', resultFormat: 'audit' }))
    ).toThrow()
  })
})

it('gates bootstrap on recovery and failure implementations and both regression suites', async () => {
  const root = directory()
  const calls = []
  await verifyBootstrap(root, async (bin, args) => {
    calls.push({ bin, args })
    if (bin === 'git' && args.includes('--show-toplevel')) {
      return root
    }
    return bin === 'gh' ? '{"private":true}' : ''
  })
  const suites = ['recovery', 'failure'].map(
    (name) => `config/scripts/devcrew-local-codex-${name}.test.mjs`
  )
  const implementations = ['recovery', 'failure'].map(
    (name) => `config/scripts/devcrew-local-codex-${name}.mjs`
  )
  const vitest = calls.find((call) => call.args[0] === 'node_modules/vitest/vitest.mjs')
  expect(vitest.args).toEqual(expect.arrayContaining(suites))
  for (const checker of ['oxlint', 'oxfmt']) {
    const call = calls.find((call) => call.args[0] === `node_modules/${checker}/bin/${checker}`)
    expect(call.args).toEqual(expect.arrayContaining([...implementations, ...suites]))
  }
})

describe('explicit product review output', () => {
  const audit = {
    findings: [
      {
        path: 'src/main/example.ts',
        line: 3,
        severity: 'high',
        message: 'Revocation must precede delivery.'
      }
    ],
    limitations: ['Installed application not exercised.']
  }
  const events = (result) =>
    [
      {
        type: 'item.completed',
        item: { type: 'command_execution', status: 'completed', exit_code: 0 }
      },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) } },
      { type: 'turn.completed' }
    ]
      .map(JSON.stringify)
      .join('\n')
  it('requires opt-in schema and successful command evidence, retaining bounded findings', () => {
    const root = directory()
    const context = createCodexContext(root, 'audit-test', true)
    expect(JSON.parse(readFileSync(context.schema, 'utf8')).required).toContain('findings')
    const output = events({ status: 'completed', headSha: sha, ...audit })
    const result = requireCodexEvidence(output, sha, true)
    expect(result.audit).toEqual(audit)
    expect(() => requireCodexEvidence(output, sha)).toThrow()
    expect(auditReceiptLines({ passed: true, codex: result }).join('\n')).toContain(
      'not security approval'
    )
  })
  it('rejects path escapes, arbitrary fields, control text, token-like content and oversized results', () => {
    for (const finding of [
      { ...audit.findings[0], path: 'src/../secret.ts' },
      { ...audit.findings[0], extra: 'raw' },
      { ...audit.findings[0], message: 'line\nbreak' },
      { ...audit.findings[0], message: 'ghp_abcdefghijklmnopqrstuvwxyz' },
      { ...audit.findings[0], line: -1 }
    ]) {
      expect(() => validateAudit({ ...audit, findings: [finding] })).toThrow()
    }
    expect(() => validateAudit({ ...audit, findings: Array(11).fill(audit.findings[0]) })).toThrow()
  })
})
