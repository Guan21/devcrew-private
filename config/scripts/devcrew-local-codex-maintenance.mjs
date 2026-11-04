import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs'
import { freemem, totalmem } from 'node:os'
import { join } from 'node:path'
import { completedTaskIds, readCompletedTask } from './devcrew-local-codex-journal.mjs'
import { loadProcessTransport, writeReport } from './devcrew-local-codex-runtime.mjs'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'

export const MAINTENANCE_PREFIX = 'DEVCREW_LOCAL_CODEX_MAINTENANCE_V1\n'
const SHA = /^[0-9a-f]{40}$/
const ID = /^[a-z0-9][a-z0-9-]{2,63}$/

export function parseMaintenance(comment) {
  if (
    comment?.user?.login !== 'Guan21' ||
    comment.author_association !== 'OWNER' ||
    !comment.body?.startsWith(MAINTENANCE_PREFIX)
  ) {
    return null
  }
  if (comment.body.length > 1500) {
    throw new Error('Maintenance envelope too large')
  }
  const value = JSON.parse(comment.body.slice(MAINTENANCE_PREFIX.length))
  if (
    !value ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(',') !==
      'id,operation,sha,targetTaskId,targetWorkerSha,workerSha' ||
    typeof value.id !== 'string' ||
    typeof value.targetTaskId !== 'string' ||
    !ID.test(value.id) ||
    !ID.test(value.targetTaskId) ||
    value.id === value.targetTaskId ||
    ![value.sha, value.workerSha, value.targetWorkerSha].every(
      (v) => typeof v === 'string' && SHA.test(v)
    ) ||
    !['inspect-failure', 'node-typecheck-capture'].includes(value.operation)
  ) {
    throw new Error('Invalid maintenance envelope')
  }
  return { ...value, mode: 'maintenance' }
}

export function maintenanceTarget(home, task) {
  const report = readCompletedTask(home, task.targetTaskId)
  if (
    report.passed !== false ||
    report.sha !== task.sha ||
    report.workerSha !== task.targetWorkerSha ||
    report.mode === 'maintenance' ||
    report.published !== true
  ) {
    throw new Error('Maintenance requires matching delivered failed evidence')
  }
  if (
    task.operation === 'node-typecheck-capture' &&
    !report.steps.some(
      (step) =>
        step.name === 'typecheck-node' && step.passed === false && step.process?.timedOut === true
    )
  ) {
    throw new Error('Capture requires a recorded Node typecheck timeout')
  }
  return report
}

export function selectMaintenance(home, tasks, completed, workerSha, requestedId) {
  // A new ID cannot silently repeat a completed capture or bypass an unresolved capture.
  const reports = [...completedTaskIds(home)].map((id) => readCompletedTask(home, id))
  if (reports.some((r) => r.maintenance?.requiresReconciliation)) {
    return { reason: 'maintenance-reconciliation' }
  }
  for (const task of tasks) {
    if (
      task.mode !== 'maintenance' ||
      task.workerSha !== workerSha ||
      completed.has(task.id) ||
      (requestedId && requestedId !== task.id)
    ) {
      continue
    }
    maintenanceTarget(home, task)
    if (
      reports.some((r) => {
        const prior = JSON.parse(r.task)
        return (
          prior.mode === 'maintenance' &&
          prior.targetTaskId === task.targetTaskId &&
          prior.targetWorkerSha === task.targetWorkerSha &&
          prior.operation === task.operation
        )
      })
    ) {
      return { reason: 'maintenance-already-attempted' }
    }
    return { task }
  }
  return {}
}

export async function runMaintenance(
  root,
  home,
  task,
  command,
  report,
  transport = loadProcessTransport
) {
  const target = maintenanceTarget(home, task)
  report.maintenance = {
    operation: task.operation,
    targetId: target.id,
    targetWorkerSha: target.workerSha,
    targetRemainsFailed: true
  }
  if (task.operation === 'inspect-failure') {
    report.diagnosis = {
      targetId: target.id,
      targetWorkerSha: target.workerSha,
      steps: target.steps
        .filter((step) => !step.passed)
        .map(({ name, passed, process, testDiagnostics }) => ({
          name,
          passed,
          ...(process ? { process } : {}),
          ...(testDiagnostics ? { testDiagnostics } : {})
        }))
    }
    report.passed = true
    report.steps.push({ name: 'maintenance-inspection', passed: true })
    return report
  }
  const workspace = join(root, '.context', 'devcrew-local-codex', 'worktrees', task.id)
  if (existsSync(workspace)) {
    throw new Error('Preserve existing maintenance worktree')
  }
  requireExternalOmxState(root)
  if ((await command('git', ['status', '--porcelain'], root)).trim()) {
    throw new Error('Dirty Worker')
  }
  const lock = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8')
  if ((await command('git', ['show', `${task.sha}:pnpm-lock.yaml`], root)) !== lock) {
    throw new Error('Frozen dependency lock differs from diagnostic source')
  }
  if (!existsSync(join(root, 'node_modules/typescript/bin/tsc'))) {
    throw new Error('Compiler unavailable')
  }
  mkdirSync(join(root, '.context', 'devcrew-local-codex', 'worktrees'), { recursive: true })
  await command('git', ['worktree', 'add', '--detach', workspace, task.sha], root)
  symlinkSync(
    join(root, 'node_modules'),
    join(workspace, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const { runProcess } = await transport(root)
  const samples = []
  const sample = () =>
    samples.push({
      at: new Date().toISOString(),
      availableBytes: freemem(),
      totalBytes: totalmem()
    })
  sample()
  const timer = setInterval(sample, 10_000)
  const startedAt = new Date().toISOString()
  const started = performance.now()
  // Until a terminal outcome is persisted, interruption is blocked by the shared claim.
  report.maintenance.requiresReconciliation = true
  try {
    const result = await runProcess({
      program: process.execPath,
      args: ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'config/tsconfig.node.json'],
      cwd: workspace,
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      timeoutMs: 15 * 60_000,
      maxOutputBytes: 1024 * 1024,
      terminationBarrier: true
    })
    sample()
    writeReport(join(workspace, '..', `${task.id}-capture.json`), {
      startedAt,
      endedAt: new Date().toISOString(),
      elapsedMs: Math.round(performance.now() - started),
      stdout: result.stdout,
      stderr: result.stderr,
      samples,
      process: result
    })
    const passed = result.code === 0 && !result.timedOut && !result.outputTruncated
    report.passed = passed
    report.maintenance.requiresReconciliation = true
    report.maintenance.termination = 'descendant-verification-unavailable'
    report.maintenance.availableMinimumBytes = Math.min(...samples.map((s) => s.availableBytes))
    report.steps.push({
      name: 'maintenance-node-capture',
      passed,
      process: {
        exitCode: result.code,
        timedOut: result.timedOut,
        outputTruncated: result.outputTruncated ?? false,
        elapsedMs: Math.round(performance.now() - started)
      }
    })
    requireExternalOmxState(workspace)
    if (
      (await command('git', ['status', '--porcelain', '--untracked-files=no'], workspace)).trim()
    ) {
      report.passed = false
      report.maintenance.requiresReconciliation = true
      throw new Error('Diagnostic tracked source changed')
    }
    return report
  } finally {
    clearInterval(timer)
  }
}

export function maintenanceReceiptLines(report) {
  if (!report.maintenance) {
    return []
  }
  return [
    `Maintenance operation: ${report.maintenance.operation}`,
    `Maintenance target: ${report.maintenance.targetId}; target remains FAIL.`,
    `Maintenance reconciliation required: ${report.maintenance.requiresReconciliation === true}`,
    'Maintenance PASS is inspection/capture only, never source acceptance or failure resolution.',
    ...(report.maintenance.termination
      ? [
          'Native descendant termination, phase/stack and paging counters: unavailable; no full-tree verification claimed.'
        ]
      : [])
  ]
}
