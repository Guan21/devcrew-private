import { join } from 'node:path'
import { readReport, writeReport, publishReport } from './devcrew-local-codex-runtime.mjs'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'
import { selectContinuation } from './devcrew-local-codex-continuation.mjs'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
import {
  completedTaskIds,
  executeJournaledTask,
  interruptedTasks,
  readCompletedTask,
  undeliveredReports
} from './devcrew-local-codex-journal.mjs'

const API = 'repos/Guan21/devcrew-private/issues/20/comments'
const CONTROL = 'DEVCREW_LOCAL_CODEX_CONTROL_V1\n'
const HEALTH = 'DEVCREW_LOCAL_CODEX_HEALTH_V1'
const REASONS = new Set([
  'continuation-conflict',
  'continuation-diagnosis-failed',
  'failure-needs-decision',
  'waiting-dependency',
  'owner-stop',
  'owner-pause',
  'incomplete-claim',
  'worker-integrity',
  'queue-conflict',
  'no-ready-task',
  'previous-task-failed-no-follow-up',
  'worker-sha-mismatch',
  'executing',
  'task-completed',
  'task-failed',
  'result-delivery-failed',
  'requested-task-unavailable',
  'local-validation-ready',
  'local-only-policy',
  'local-mode-required'
])

function lastTaskSummary(task) {
  if (
    !/^[a-z0-9][a-z0-9-]{2,63}$/.test(task?.id ?? '') ||
    !['PASS', 'FAIL', 'LOCAL_READY'].includes(task?.result)
  ) {
    return null
  }
  return { id: task.id, result: task.result }
}

function healthDetails(status) {
  const lastTask = lastTaskSummary(status.lastTask)
  return {
    ...(REASONS.has(status.reason) ? { reason: status.reason } : {}),
    ...(lastTask ? { lastTask } : {})
  }
}
const owner = (comment) =>
  comment.user?.login === 'Guan21' && comment.author_association === 'OWNER'

export function latestControl(comments, workerSha, after = 0) {
  let latest = null
  for (const comment of comments) {
    if (
      !owner(comment) ||
      !Number.isSafeInteger(comment.id) ||
      comment.id <= after ||
      !comment.body?.startsWith(CONTROL) ||
      comment.body.length > 500
    ) {
      continue
    }
    try {
      const value = JSON.parse(comment.body.slice(CONTROL.length))
      if (
        Object.keys(value).sort().join(',') !== 'action,workerSha' ||
        value.workerSha !== workerSha ||
        !['pause', 'resume', 'stop'].includes(value.action)
      ) {
        continue
      }
      if (!latest || comment.id > latest.id) {
        latest = { id: comment.id, action: value.action }
      }
    } catch {
      /* Malformed control comments never change local policy. */
    }
  }
  return latest
}

export function recordedTaskIds(comments) {
  return new Set(
    comments.flatMap((comment) => {
      if (!owner(comment) || !comment.body?.startsWith('DEVCREW_LOCAL_CODEX_RESULT_V1\n')) {
        return []
      }
      const id = /^Task: ([a-z0-9][a-z0-9-]{2,63})$/m.exec(comment.body)?.[1]
      return id ? [id] : []
    })
  )
}

export function assertQueueIdentity(comments, parseTask) {
  const ids = new Map()
  for (const comment of comments) {
    let task
    try {
      task = parseTask(comment)
    } catch {
      continue
    }
    if (!task) {
      continue
    }
    const identity = JSON.stringify(task)
    if (ids.has(task.id) && ids.get(task.id) !== identity) {
      throw new Error('Conflicting queued task ID')
    }
    ids.set(task.id, identity)
  }
}

export async function verifyWorkerIdentity(root, workerSha, command) {
  requireExternalOmxState(root)
  if (
    (await command('git', ['rev-parse', 'HEAD'], root)).trim() !== workerSha ||
    (await command('git', ['status', '--porcelain'], root)).trim()
  ) {
    throw new Error('Running Worker code or worktree changed; do not execute new tasks')
  }
}

export async function updateHeartbeat(home, status, comments, command, now = Date.now()) {
  const path = join(home, 'heartbeat.json')
  const previous = readReport(path)
  const details = healthDetails(status)
  const signature = JSON.stringify([
    status.workerSha,
    status.state,
    status.task ?? null,
    ...(Object.keys(details).length ? [details] : [])
  ])
  if (previous?.signature === signature && now - previous.at < 15 * 60_000) {
    return
  }
  const marker = `${HEALTH}\nWorker SHA: ${status.workerSha}\n`
  const body = [
    marker.trimEnd(),
    `State: ${status.state}`,
    `Task: ${status.task ?? 'none'}`,
    ...(details.reason ? [`Reason: ${details.reason}`] : []),
    ...(details.lastTask
      ? [`Last task: ${details.lastTask.id}; result=${details.lastTask.result}`]
      : []),
    `Observed at: ${new Date(now).toISOString()}`,
    'No merge, deployment or live Source activation.'
  ].join('\n')
  const existing = comments
    .filter((comment) => owner(comment) && comment.body?.startsWith(marker))
    .sort((a, b) => b.id - a.id)[0]
  const id = existing?.id ?? (previous?.workerSha === status.workerSha ? previous.id : null)
  // Re-read comments when delivery failed: a lost create response must not multiply heartbeats.
  const response = JSON.parse(
    await command(
      'gh',
      [
        'api',
        '--method',
        id ? 'PATCH' : 'POST',
        id ? `repos/Guan21/devcrew-private/issues/comments/${id}` : API,
        '--input',
        '-'
      ],
      undefined,
      JSON.stringify({ body })
    )
  )
  if (!Number.isSafeInteger(response.id) || response.id < 1) {
    throw new Error('Heartbeat acknowledgement missing')
  }
  writeReport(path, { signature, at: now, id: response.id, workerSha: status.workerSha })
}

export async function pollWorker({
  root,
  home,
  options,
  command,
  parseTask,
  selectTasks,
  runTask
}) {
  const stateFile = join(home, 'control.json')
  const stored = readReport(stateFile) ?? { id: 0, action: 'resume' }
  const comments = JSON.parse(
    await command('gh', ['api', `${API}?per_page=100`, '--paginate', '--slurp'])
  ).flat()
  const control = latestControl(comments, options.workerSha, stored.id)
  const current = control ?? stored
  if (control) {
    writeReport(stateFile, control)
  }
  let healthWrites = Promise.resolve()
  const previousSession = readReport(join(home, 'session.json'))
  let lastTask =
    previousSession?.workerSha === options.workerSha
      ? lastTaskSummary(previousSession.lastTask)
      : null
  let lastTaskRecoveryError
  try {
    if (
      previousSession?.workerSha === options.workerSha &&
      previousSession.task &&
      completedTaskIds(home).has(previousSession.task)
    ) {
      const terminal = readCompletedTask(home, previousSession.task)
      if (terminal.workerSha === options.workerSha && typeof terminal.passed === 'boolean') {
        lastTask = lastTaskSummary({
          id: terminal.id,
          result: reportOutcome(terminal)
        })
      }
    }
  } catch (error) {
    lastTaskRecoveryError = error
  }
  const health = (state, task, reason) => {
    healthWrites = healthWrites
      .catch(() => {})
      .then(async () => {
        writeReport(join(home, 'session.json'), {
          workerSha: options.workerSha,
          state,
          task: task ?? null,
          ...healthDetails({ reason, lastTask }),
          pid: process.pid,
          observedAt: new Date().toISOString()
        })
        if (options.publish) {
          await updateHeartbeat(
            home,
            { workerSha: options.workerSha, state, task, reason, lastTask },
            comments,
            command
          )
        }
      })
    return healthWrites
  }
  if (current.action === 'stop') {
    await health('stopped', undefined, 'owner-stop')
    return { stop: true }
  }
  if (options.publish) {
    try {
      for (const item of undeliveredReports(home)) {
        await publishReport(item.report, item.path, command)
      }
    } catch (error) {
      await health('blocked', undefined, 'result-delivery-failed').catch(() => {})
      throw error
    }
  }
  if (current.action === 'pause') {
    await health('paused', undefined, 'owner-pause')
    return { paused: true }
  }
  let gate = 'worker-integrity'
  try {
    await verifyWorkerIdentity(root, options.workerSha, command)
    if (lastTaskRecoveryError) {
      throw lastTaskRecoveryError
    }
    if (interruptedTasks(home).length) {
      await health('blocked', undefined, 'incomplete-claim')
      return { blocked: true }
    }
    gate = 'queue-conflict'
    assertQueueIdentity(comments, parseTask)
  } catch (error) {
    await health('blocked', undefined, gate)
    throw error
  }
  const completed = new Set([...recordedTaskIds(comments), ...completedTaskIds(home)])
  const allTasks = selectTasks(comments, new Set())
  const tasks = allTasks
    .filter((task) => !completed.has(task.id))
    .filter((task) => !options.taskId || options.taskId === task.id)
  if (options.taskId && tasks.length !== 1) {
    await health('blocked', undefined, 'requested-task-unavailable')
    throw new Error('Requested task absent or already completed')
  }
  let selected
  try {
    selected = selectContinuation(
      home,
      allTasks,
      completed,
      options.workerSha,
      options.publish,
      options.taskId
    )
  } catch (error) {
    await health('blocked', undefined, 'continuation-conflict')
    throw error
  }
  const task = selected.task
  if (!task && selected.reason) {
    await health('blocked', undefined, selected.reason)
    return { blocked: true }
  }
  // Poll controls between tasks, including automatic diagnosis; active children always drain.
  if (!task) {
    await health(
      'idle',
      undefined,
      lastTask?.result === 'FAIL' ? 'previous-task-failed-no-follow-up' : 'no-ready-task'
    )
    return {}
  }
  if (task.workerSha && task.workerSha !== options.workerSha) {
    await health('worker-mismatch', task.id, 'worker-sha-mismatch')
    return { blocked: true }
  }
  if (
    (options.localOnly && task.typecheck !== 'deferred' && task.mode !== 'diagnose') ||
    (task.typecheck === 'deferred' && !options.localOnly)
  ) {
    await health(
      'blocked',
      undefined,
      options.localOnly ? 'local-only-policy' : 'local-mode-required'
    )
    return { blocked: true }
  }
  if (
    task.typecheck === 'isolated-ci' &&
    options.allowIsolatedCi !== true &&
    !options.ciRepository
  ) {
    await health('blocked', undefined, 'typecheck-ci-supervision-required')
    return { blocked: true }
  }
  await health('running', task.id, 'executing')
  let ticking = false
  const heartbeat = setInterval(() => {
    if (!ticking) {
      ticking = true
      health('running', task.id, 'executing')
        .catch(() => {})
        .finally(() => {
          ticking = false
        })
    }
  }, 60_000)
  let item
  try {
    item = await executeJournaledTask(home, task, options.workerSha, () =>
      runTask(root, task, { ...options, publish: false }, command)
    )
  } finally {
    clearInterval(heartbeat)
    await healthWrites.catch(() => {})
  }
  const outcome = reportOutcome(item.report)
  lastTask = lastTaskSummary({ id: task.id, result: outcome })
  if (options.publish) {
    try {
      await publishReport(item.report, item.path, command)
    } catch (error) {
      await health('blocked', undefined, 'result-delivery-failed').catch(() => {})
      throw error
    }
  }
  await health(
    outcome === 'FAIL' ? 'task-failed' : 'idle',
    undefined,
    outcome === 'LOCAL_READY'
      ? 'local-validation-ready'
      : outcome === 'PASS'
        ? 'task-completed'
        : 'task-failed'
  )
  return { report: item.report }
}
