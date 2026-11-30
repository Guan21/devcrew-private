import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow, RunRow, TaskRow } from '../runtime/orchestration/types'
import { mintDispatchCapabilityInTransaction } from '../runtime/orchestration/db/dispatch-context/dispatch-capability'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction
} from '../runtime/orchestration/db/lifecycle-transition'

export type SessionNativeOperationLedger = Readonly<{
  db: OrchestrationDb
  run: Readonly<RunRow>
  task?: Readonly<TaskRow>
  dispatch?: Readonly<DispatchContextRow>
}>

const ledgers = new WeakSet<object>()

export class SessionNativeOperationCommitError extends Error {
  constructor(
    readonly firstError: unknown,
    readonly cleanupError?: unknown
  ) {
    super('Session native operation commit outcome is unknown; automatic retry is forbidden')
    this.name = 'SessionNativeOperationCommitError'
  }
}

function freezeLedger(value: SessionNativeOperationLedger): SessionNativeOperationLedger {
  const ledger = Object.freeze({
    db: value.db,
    run: Object.freeze({ ...value.run }),
    ...(value.task ? { task: Object.freeze({ ...value.task }) } : {}),
    ...(value.dispatch ? { dispatch: Object.freeze({ ...value.dispatch }) } : {})
  })
  ledgers.add(ledger)
  return ledger
}

function requireAuthority(
  runtime: OrcaRuntimeService,
  handle: string,
  paneKey: string,
  processIncarnation: string,
  launchTokenHash?: string
): void {
  const authority = runtime.getOrchestrationDispatchAuthority(handle)
  if (
    !authority ||
    authority.paneKey !== paneKey ||
    authority.processIncarnation !== processIncarnation ||
    (launchTokenHash !== undefined && authority.launchTokenHash !== launchTokenHash)
  ) {
    throw new Error('Session native operation terminal authority changed')
  }
}

export function createSessionNativeRunTask(
  runtime: OrcaRuntimeService,
  params: {
    coordinatorHandle: string
    coordinatorPaneKey: string
    coordinatorProcessIncarnation: string
    prompt: string
    checkCurrent: () => void
    captureRunCreation: () => { complete: (runId: string) => void; discard: () => void } | null
    onLedger?: (ledger: SessionNativeOperationLedger) => void
  }
): SessionNativeOperationLedger {
  params.checkCurrent()
  requireAuthority(
    runtime,
    params.coordinatorHandle,
    params.coordinatorPaneKey,
    params.coordinatorProcessIncarnation
  )
  const db = runtime.getOrchestrationDb()
  if (db.db.isTransaction) {
    throw new Error('Session native Run creation requires an outermost transaction')
  }
  const priorRun = db.getCurrentRunForPane(params.coordinatorPaneKey)
  const capture = params.captureRunCreation()
  if (!capture) {
    throw new Error('Session native operation Run capture is unavailable')
  }
  let ledger: SessionNativeOperationLedger
  try {
    let run: RunRow
    try {
      run = db.createRun({
        objective: params.prompt,
        coordinatorHandle: params.coordinatorHandle,
        coordinatorPaneKey: params.coordinatorPaneKey
      })
    } catch (error) {
      throw new SessionNativeOperationCommitError(error)
    }
    ledger = freezeLedger({ db, run })
    params.onLedger?.(ledger)
    capture.complete(run.id)
  } finally {
    capture.discard()
  }
  runtime.cancelMessageWaiters(params.coordinatorHandle)
  if (priorRun) {
    runtime.cancelMessageWaiters(`run:${priorRun.id}`)
  }
  params.checkCurrent()
  requireAuthority(
    runtime,
    params.coordinatorHandle,
    params.coordinatorPaneKey,
    params.coordinatorProcessIncarnation
  )
  if (!checkSessionNativeOperationLedger(runtime, ledger)) {
    throw new Error('Session native Run changed before Task creation')
  }
  let task: TaskRow
  try {
    task = db.createTask({
      spec: params.prompt,
      runId: ledger.run.id,
      createdByTerminalHandle: params.coordinatorHandle,
      createdByPaneKey: params.coordinatorPaneKey,
      createdByProcessIncarnation: params.coordinatorProcessIncarnation,
      createdByRunGeneration: ledger.run.consumer_generation
    })
  } catch (error) {
    throw new SessionNativeOperationCommitError(error)
  }
  ledger = freezeLedger({ ...ledger, task })
  params.onLedger?.(ledger)
  return ledger
}

export function commitSessionNativeDispatch(
  runtime: OrcaRuntimeService,
  ledger: SessionNativeOperationLedger,
  params: {
    agentHandle: string
    agentPaneKey: string
    agentProcessIncarnation: string
    agentLaunchTokenHash: string
    checkCurrent: () => void
  }
): SessionNativeOperationLedger {
  const db = ledger.db
  if (db.db.isTransaction) {
    throw new Error('Session native dispatch requires an outermost transaction')
  }
  const transaction = beginLifecycleWriteTransaction(db.db, 'session_native_dispatch')
  let committing = false
  try {
    params.checkCurrent()
    if (!checkSessionNativeOperationLedger(runtime, ledger) || !ledger.task || ledger.dispatch) {
      throw new Error('Session native prepared database identity changed')
    }
    requireAuthority(
      runtime,
      params.agentHandle,
      params.agentPaneKey,
      params.agentProcessIncarnation,
      params.agentLaunchTokenHash
    )
    requireAuthority(
      runtime,
      ledger.run.coordinator_handle!,
      ledger.run.coordinator_pane_key!,
      ledger.task.created_by_process_incarnation!
    )
    if (
      params.agentHandle === ledger.run.coordinator_handle ||
      params.agentPaneKey === ledger.run.coordinator_pane_key
    ) {
      throw new Error('Session native agent cannot be its coordinator')
    }
    const dispatch = db.createDispatchContext({
      taskId: ledger.task.id,
      assigneeHandle: params.agentHandle,
      assigneePaneKey: params.agentPaneKey,
      processIncarnation: params.agentProcessIncarnation,
      launchTokenHash: params.agentLaunchTokenHash,
      creator: {
        kind: 'terminal',
        handle: ledger.run.coordinator_handle!,
        paneKey: ledger.run.coordinator_pane_key!,
        processIncarnation: ledger.task.created_by_process_incarnation!
      },
      maxDepth: runtime.getNestedWorkerMaxDepth()
    })
    mintDispatchCapabilityInTransaction.call(db, {
      dispatchId: dispatch.id,
      paneKey: params.agentPaneKey,
      processIncarnation: params.agentProcessIncarnation
    })
    const updatedDispatch = db.getDispatchContextById(dispatch.id)
    const updatedTask = db.getTask(ledger.task.id)
    if (!updatedDispatch?.capability_hash || !updatedTask) {
      throw new Error('Session native dispatch commit snapshot is unavailable')
    }
    const updated = freezeLedger({ ...ledger, task: updatedTask, dispatch: updatedDispatch })
    committing = true
    commitLifecycleWriteTransaction(db.db, transaction)
    return updated
  } catch (error) {
    try {
      rollbackLifecycleWriteTransaction(db.db, transaction)
    } catch (cleanupError) {
      throw new SessionNativeOperationCommitError(error, cleanupError)
    }
    if (committing) {
      throw new SessionNativeOperationCommitError(error)
    }
    throw error
  }
}

export function sameSessionNativeRow(expected: object, actual: object | undefined): boolean {
  if (!actual) {
    return false
  }
  return Object.entries(expected).every(
    ([key, value]) => key === 'last_heartbeat_at' || actual[key as keyof typeof actual] === value
  )
}

export function checkSessionNativeOperationLedger(
  runtime: OrcaRuntimeService,
  ledger: SessionNativeOperationLedger
): boolean {
  if (!ledgers.has(ledger) || runtime.getOrchestrationDb() !== ledger.db) {
    return false
  }
  const db = ledger.db
  if (
    ledger.run.home_database !== 'this_database' ||
    ledger.run.legacy !== 0 ||
    !sameSessionNativeRow(ledger.run, db.getRun(ledger.run.id)) ||
    db.getCurrentRunForPane(ledger.run.coordinator_pane_key!)?.id !== ledger.run.id
  ) {
    return false
  }
  if (!ledger.task) {
    return true
  }
  if (!sameSessionNativeRow(ledger.task, db.getTask(ledger.task.id))) {
    return false
  }
  const rows = db.db
    .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ? ORDER BY rowid')
    .all(ledger.task.id) as DispatchContextRow[]
  if (
    rows.length !== (ledger.dispatch ? 1 : 0) ||
    (ledger.dispatch && !sameSessionNativeRow(ledger.dispatch, rows[0]))
  ) {
    return false
  }
  return !db.db
    .prepare(`SELECT 1 AS linked FROM dispatch_contexts d
    WHERE d.task_id = ? AND (
      EXISTS (SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id) OR
      EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id) OR
      EXISTS (SELECT 1 FROM worker_terminal_resources r WHERE r.owner_dispatch_id = d.id OR r.origin_dispatch_id = d.id)
    ) UNION ALL SELECT 1 FROM remote_dispatch_attachments WHERE task_id = ? LIMIT 1`)
    .get(ledger.task.id, ledger.task.id)
}
