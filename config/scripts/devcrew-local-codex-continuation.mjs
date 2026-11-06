import { createHash } from 'node:crypto'
import { readCompletedTask } from './devcrew-local-codex-journal.mjs'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'

const ID = /^[a-z0-9][a-z0-9-]{2,63}$/

export function validContinuation(task) {
  if (Object.hasOwn(task, 'after')) {
    const after = task.after
    if (
      !task.workerSha ||
      !after ||
      Array.isArray(after) ||
      Object.keys(after).sort().join(',') !== 'result,taskId' ||
      typeof after.taskId !== 'string' ||
      !ID.test(after.taskId) ||
      after.taskId === task.id ||
      !['PASS', 'FAIL', 'LOCAL_READY'].includes(after.result) ||
      (after.result === 'LOCAL_READY' && task.typecheck !== 'deferred')
    ) {
      return false
    }
  }
  return (
    !Object.hasOwn(task, 'onFailure') ||
    (task.onFailure === 'diagnose' && !!task.workerSha && task.mode !== 'diagnose')
  )
}

export function automaticDiagnosis(task) {
  const suffix = createHash('sha256').update(JSON.stringify(task)).digest('hex').slice(0, 24)
  return {
    id: `auto-diagnose-${suffix}`,
    branch: task.branch,
    sha: task.sha,
    workerSha: task.workerSha,
    mode: 'diagnose',
    targetTaskId: task.id,
    goal: 'Inspect the preserved failed report only. No model, repair, replay or claim changes. Diagnostic PASS is evidence inspection only; unknown remains unknown.'
  }
}

export function selectContinuation(
  home,
  tasks,
  completed,
  workerSha,
  published = false,
  requestedId = null
) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const reports = new Map()
  const reportFor = (task) => {
    if (!completed.has(task.id)) {
      return null
    }
    if (!reports.has(task.id)) {
      const report = readCompletedTask(home, task.id)
      reportOutcome(report)
      if (
        report.task !== JSON.stringify(task) ||
        report.workerSha !== workerSha ||
        typeof report.passed !== 'boolean' ||
        (published && !report.published)
      ) {
        throw new Error('Continuation requires matching durable delivered evidence')
      }
      reports.set(task.id, report)
    }
    return reports.get(task.id)
  }
  for (const task of tasks.filter((t) => t.after && t.workerSha === workerSha)) {
    const seen = new Set([task.id])
    let node = task
    while (node.after) {
      node = byId.get(node.after.taskId)
      if (!node || node.workerSha !== task.workerSha || seen.has(node.id) || seen.size >= 32) {
        throw new Error('Continuation parent missing, mismatched, cyclic or over budget')
      }
      seen.add(node.id)
    }
  }
  let needsDecision = false
  const requestedTask = requestedId ? byId.get(requestedId) : null
  for (const task of tasks) {
    if (task.workerSha !== workerSha || task.onFailure !== 'diagnose') {
      continue
    }
    const report = reportFor(task)
    if (!report || reportOutcome(report) !== 'FAIL') {
      continue
    }
    const diagnosis = automaticDiagnosis(task)
    const followsFailure =
      requestedTask?.workerSha === workerSha &&
      requestedTask.after?.taskId === task.id &&
      requestedTask.after.result === 'FAIL'
    if (requestedId && requestedId !== diagnosis.id && !followsFailure) {
      continue
    }
    if (byId.has(diagnosis.id)) {
      throw new Error('Automatic diagnosis ID conflicts with queue')
    }
    if (!completed.has(diagnosis.id)) {
      return followsFailure ? { reason: 'waiting-dependency' } : { task: diagnosis }
    }
    const diagnostic = reportFor(diagnosis)
    if (!diagnostic || reportOutcome(diagnostic) !== 'PASS') {
      return { reason: 'continuation-diagnosis-failed' }
    }
    const resolved = tasks.some((followup) => {
      if (
        followup.workerSha !== workerSha ||
        followup.after?.taskId !== task.id ||
        followup.after.result !== 'FAIL' ||
        followup.mode === 'diagnose'
      ) {
        return false
      }
      const terminal = reportFor(followup)
      if (!terminal) {
        return false
      }
      const outcome = reportOutcome(terminal)
      return (
        outcome === 'PASS' ||
        (task.typecheck === 'deferred' &&
          followup.typecheck === 'deferred' &&
          outcome === 'LOCAL_READY')
      )
    })
    needsDecision ||= !resolved
  }
  let waiting = false
  for (const task of tasks) {
    if (completed.has(task.id)) {
      continue
    }
    if (requestedId && requestedId !== task.id) {
      continue
    }
    if (!task.after) {
      return { task }
    }
    if (task.workerSha !== workerSha) {
      if (requestedId) {
        return { reason: 'worker-sha-mismatch' }
      }
      continue
    }
    const report = reportFor(byId.get(task.after.taskId))
    if (!report) {
      waiting = true
      continue
    }
    if (reportOutcome(report) === task.after.result) {
      return { task }
    }
  }
  return {
    reason: needsDecision ? 'failure-needs-decision' : waiting ? 'waiting-dependency' : null
  }
}
