import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import {
  MAINTENANCE_PREFIX,
  parseMaintenance,
  selectMaintenance,
  runMaintenance
} from './devcrew-local-codex-maintenance.mjs'
import { executeJournaledTask } from './devcrew-local-codex-journal.mjs'
import { parseTrustedTask } from './devcrew-local-codex-worker.mjs'
import { pollWorker } from './devcrew-local-codex-watch.mjs'
const roots = []
const workerSha = 'b'.repeat(40)
const sha = 'a'.repeat(40)
const envelope = {
  id: 'maintenance-capture-one',
  operation: 'node-typecheck-capture',
  sha,
  workerSha,
  targetTaskId: 'failed-audit',
  targetWorkerSha: sha
}
const comment = (v = envelope) => ({
  user: { login: 'Guan21' },
  author_association: 'OWNER',
  body: MAINTENANCE_PREFIX + JSON.stringify(v)
})
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
async function fixture(targetWorkerSha = sha) {
  const root = mkdtempSync(join(tmpdir(), 'worker-maintenance-'))
  roots.push(root)
  const task = {
    id: 'failed-audit',
    sha,
    workerSha: targetWorkerSha,
    mode: 'qa',
    onFailure: 'diagnose'
  }
  const item = await executeJournaledTask(root, task, targetWorkerSha, async () => ({
    version: 2,
    id: task.id,
    task: JSON.stringify(task),
    sha,
    workerSha: targetWorkerSha,
    mode: 'qa',
    passed: false,
    published: true,
    steps: [{ name: 'typecheck-node', passed: false, process: { timedOut: true } }]
  }))
  return { root, task, item }
}
it('accepts only Owner fixed operations and rejects command or permission fields', () => {
  expect(parseTrustedTask(comment()).mode).toBe('maintenance')
  expect(parseMaintenance({ ...comment(), user: { login: 'attacker' } })).toBeNull()
  for (const v of [
    { ...envelope, command: 'powershell' },
    { ...envelope, after: {} },
    { ...envelope, operation: 'upgrade' },
    { ...envelope, workerSha: 'bad' },
    { ...envelope, id: '../escape' },
    { ...envelope, publish: true }
  ]) {
    expect(() => parseMaintenance(comment(v))).toThrow()
  }
})
it('selects maintenance despite a failed development chain, matching target identity', async () => {
  const f = await fixture()
  const task = parseMaintenance(comment())
  expect(selectMaintenance(f.root, [task], new Set(['remote-only-id']), workerSha).task).toEqual(
    task
  )
  expect(() =>
    selectMaintenance(f.root, [{ ...task, sha: workerSha }], new Set(), workerSha)
  ).toThrow()
  expect(selectMaintenance(f.root, [task], new Set(), sha).task).toBeUndefined()
})
it('inspection never invokes a command or changes target bytes', async () => {
  const f = await fixture()
  const before = readFileSync(f.item.path)
  const command = vi.fn()
  const task = { ...parseMaintenance(comment()), operation: 'inspect-failure' }
  const report = { steps: [] }
  await runMaintenance(f.root, f.root, task, command, report)
  expect(command).not.toHaveBeenCalled()
  expect(report.passed).toBe(true)
  expect(readFileSync(f.item.path)).toEqual(before)
})
it('completed capture prevents reissue under another ID and unresolved capture blocks the lane', async () => {
  const f = await fixture()
  const task = parseMaintenance(comment())
  const report = {
    version: 2,
    task: JSON.stringify(task),
    id: task.id,
    sha,
    workerSha,
    mode: 'maintenance',
    passed: true,
    steps: [],
    maintenance: {}
  }
  const item = await executeJournaledTask(f.root, task, workerSha, async () => report)
  expect(
    selectMaintenance(f.root, [{ ...task, id: 'another-capture' }], new Set(), workerSha).reason
  ).toBe('maintenance-already-attempted')
  writeFileSync(
    item.path,
    JSON.stringify({ ...report, maintenance: { requiresReconciliation: true } })
  )
  expect(selectMaintenance(f.root, [], new Set(), workerSha).reason).toBe(
    'maintenance-reconciliation'
  )
})
it('pause stops maintenance before execution; incomplete claim also stops it', async () => {
  const f = await fixture()
  const task = parseMaintenance(comment())
  const args = {
    root: f.root,
    home: f.root,
    options: { workerSha, publish: false },
    command: vi.fn(async (bin, argv) =>
      bin === 'gh' ? '[[]]' : argv.includes('HEAD') ? workerSha : ''
    ),
    parseTask: () => task,
    selectTasks: () => [task],
    runTask: vi.fn()
  }
  writeFileSync(join(f.root, 'control.json'), JSON.stringify({ id: 1, action: 'pause' }))
  expect((await pollWorker(args)).paused).toBe(true)
  expect(args.runTask).not.toHaveBeenCalled()
  writeFileSync(join(f.root, 'control.json'), JSON.stringify({ id: 2, action: 'resume' }))
  await expect(
    executeJournaledTask(f.root, task, workerSha, async () => {
      throw new Error('crash')
    })
  ).rejects.toThrow()
  expect((await pollWorker(args)).blocked).toBe(true)
  expect(args.runTask).not.toHaveBeenCalled()
})
it('fixed isolated capture has a bounded command, local streams, and an explicit verification hold', async () => {
  const f = await fixture()
  const task = parseMaintenance(comment())
  mkdirSync(join(f.root, 'node_modules/typescript/bin'), { recursive: true })
  writeFileSync(join(f.root, 'node_modules/typescript/bin/tsc'), '')
  writeFileSync(join(f.root, 'pnpm-lock.yaml'), 'frozen\n')
  const command = vi.fn(async (bin, args) => {
    if (args[0] === 'show') {
      return 'frozen\n'
    }
    if (args[0] === 'worktree') {
      mkdirSync(args[3])
    }
    return ''
  })
  const runProcess = vi.fn(async () => ({
    code: 0,
    timedOut: false,
    stdout: 'LOCAL ONLY',
    stderr: ''
  }))
  const report = { steps: [] }
  await runMaintenance(f.root, f.root, task, command, report, async () => ({ runProcess }))
  expect(runProcess.mock.calls[0][0]).toMatchObject({
    timeoutMs: 900000,
    terminationBarrier: true,
    args: ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'config/tsconfig.node.json']
  })
  expect(report.passed).toBe(true)
  expect(JSON.stringify(report)).not.toContain('LOCAL ONLY')
  expect(report.maintenance.requiresReconciliation).toBe(true)
})

it('polls a real durable maintenance journal and never releases a failed PASS dependency', async () => {
  const f = await fixture(workerSha)
  const task = {
    ...parseMaintenance(comment()),
    operation: 'inspect-failure',
    targetWorkerSha: workerSha
  }
  const dependent = {
    id: 'waiting-product-qa',
    mode: 'qa',
    sha,
    workerSha,
    after: { taskId: f.task.id, result: 'PASS' }
  }
  const execute = vi.fn(async (root, selected) => {
    const report = {
      version: 2,
      id: selected.id,
      task: JSON.stringify(selected),
      sha,
      workerSha,
      mode: 'maintenance',
      published: false,
      passed: false,
      steps: []
    }
    return runMaintenance(
      root,
      f.root,
      selected,
      () => {
        throw new Error('No commands')
      },
      report
    )
  })
  const args = {
    root: f.root,
    home: f.root,
    options: { workerSha, publish: false },
    command: async (bin, argv) => (bin === 'gh' ? '[[]]' : argv.includes('HEAD') ? workerSha : ''),
    parseTask: () => null,
    selectTasks: () => [f.task, dependent, task],
    runTask: execute
  }
  expect((await pollWorker(args)).report.passed).toBe(true)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(execute.mock.calls[0][1].id).toBe(task.id)
  expect(selectMaintenance(f.root, [task], new Set([task.id]), workerSha).task).toBeUndefined()
  expect(JSON.parse(readFileSync(f.item.path, 'utf8')).passed).toBe(false)
  expect(execute).toHaveBeenCalledTimes(1)
})
