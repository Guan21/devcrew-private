import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { readReport, writeReport } from './devcrew-local-codex-runtime.mjs'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
import { verifyLocalArtifact } from './devcrew-local-codex-local-artifact.mjs'

function directory(path) {
  if (!existsSync(path)) {
    mkdirSync(path, { mode: 0o700 })
  }
  const state = lstatSync(path)
  if (!state.isDirectory() || state.isSymbolicLink()) {
    throw new Error('Unsafe journal directory')
  }
  return path
}

function read(path) {
  const state = lstatSync(path, { throwIfNoEntry: false })
  if (!state) {
    return null
  }
  if (!state.isFile() || state.isSymbolicLink()) {
    throw new Error('Unsafe journal file')
  }
  return readReport(path)
}

function exclusive(path, value) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(value, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function taskJournal(home, id) {
  if (!/^[a-z0-9][a-z0-9-]{2,63}$/.test(id)) {
    throw new Error('Unsafe journal task ID')
  }
  directory(home)
  return {
    claim: join(directory(join(home, 'claims')), `${id}.json`),
    report: join(directory(join(home, 'reports')), `${id}.json`)
  }
}

export function interruptedTasks(home) {
  const claims = join(home, 'claims')
  if (!existsSync(claims)) {
    return []
  }
  directory(claims)
  return readdirSync(claims)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      const id = name.slice(0, -5)
      const paths = taskJournal(home, id)
      const claim = read(paths.claim)
      if (claim?.version !== 1 || claim.id !== id) {
        throw new Error('Invalid task claim')
      }
      const report = read(paths.report)
      if (report && (report.task !== claim.task || report.id !== id)) {
        throw new Error('Journal identity mismatch')
      }
      return report ? [] : [id]
    })
}

export function readCompletedTask(home, id) {
  const paths = taskJournal(home, id)
  const claim = read(paths.claim)
  const report = read(paths.report)
  const task = report ? JSON.parse(report.task) : null
  if (
    !claim ||
    claim.version !== 1 ||
    !report ||
    report.version !== 2 ||
    claim.id !== id ||
    report.id !== id ||
    claim.task !== report.task ||
    typeof claim.workerSha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(claim.workerSha) ||
    claim.workerSha !== report.workerSha ||
    (Object.hasOwn(task ?? {}, 'workerSha') && task.workerSha !== claim.workerSha) ||
    task?.id !== id ||
    task?.sha !== report.sha
  ) {
    throw new Error('Completed task identity unavailable')
  }
  if (reportOutcome(report) === 'LOCAL_READY' && report.localArtifact) {
    verifyLocalArtifact(report.localValidation.root, report.localArtifact, report.sha)
  }
  return report
}

export async function executeJournaledTask(home, task, workerSha, execute) {
  const paths = taskJournal(home, task.id)
  const identity = JSON.stringify(task)
  let claim = read(paths.claim)
  if (claim && (claim.version !== 1 || claim.task !== identity)) {
    throw new Error('Task ID reused with different immutable input')
  }
  const previous = read(paths.report)
  if (previous) {
    if (!claim || previous.task !== identity || previous.id !== task.id) {
      throw new Error('Journal identity mismatch')
    }
    return { report: readCompletedTask(home, task.id), path: paths.report }
  }
  if (claim) {
    throw new Error('Interrupted task requires reconciliation; never replayed')
  }
  claim = {
    version: 1,
    id: task.id,
    task: identity,
    workerSha,
    startedAt: new Date().toISOString()
  }
  // Claim reaches disk before checkout, Codex or publication can start.
  exclusive(paths.claim, claim)
  const report = await execute()
  if (report?.version !== 2 || report.task !== identity || report.id !== task.id) {
    throw new Error('Execution returned an invalid report')
  }
  reportOutcome(report)
  writeReport(paths.report, report)
  return { report, path: paths.report }
}

export function undeliveredReports(home) {
  const reports = join(home, 'reports')
  if (!existsSync(reports)) {
    return []
  }
  directory(reports)
  return readdirSync(reports)
    .filter((name) => name.endsWith('.json'))
    .flatMap((name) => {
      const paths = taskJournal(home, name.slice(0, -5))
      const report = read(paths.report)
      const claim = read(paths.claim)
      if (!claim || report?.task !== claim.task || report.id !== claim.id) {
        throw new Error('Journal delivery identity mismatch')
      }
      return report.published ? [] : [{ report, path: paths.report }]
    })
}

export function completedTaskIds(home) {
  const reports = join(home, 'reports')
  if (!existsSync(reports)) {
    return new Set()
  }
  directory(reports)
  return new Set(
    readdirSync(reports)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const id = name.slice(0, -5)
        const paths = taskJournal(home, id)
        const report = read(paths.report)
        const claim = read(paths.claim)
        if (!claim || report?.task !== claim.task || report.id !== id) {
          throw new Error('Journal identity mismatch')
        }
        return id
      })
  )
}

export function acquireSessionLock(home, probe = (pid) => process.kill(pid, 0)) {
  directory(home)
  const lock = join(home, 'worker.lock')
  const guard = join(home, 'lock-transition')
  mkdirSync(guard)
  const token = randomUUID()
  try {
    if (existsSync(lock)) {
      directory(lock)
      const owner = read(join(lock, 'pid.json'))
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
          owner?.token ?? ''
        ) ||
        owner.host !== hostname() ||
        !Number.isSafeInteger(owner.pid) ||
        owner.pid < 1
      ) {
        throw new Error('Unverifiable lock owner; preserve for local reconciliation')
      }
      let exited = false
      try {
        probe(owner.pid)
      } catch (error) {
        exited = error.code === 'ESRCH'
      }
      if (!exited) {
        throw new Error('Lock owner live or unverifiable')
      }
      // In-flight claims still block execution after taking over an exited session.
      renameSync(lock, join(home, `exited-lock-${owner.token}`))
    }
    mkdirSync(lock)
    exclusive(join(lock, 'pid.json'), { pid: process.pid, host: hostname(), token })
  } finally {
    rmSync(guard, { recursive: true })
  }
  return () => {
    if (read(join(lock, 'pid.json'))?.token === token) {
      rmSync(lock, { recursive: true })
    }
  }
}
