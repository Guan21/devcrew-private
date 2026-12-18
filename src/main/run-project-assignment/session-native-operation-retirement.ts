import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { DispatchContextRow, TaskRow } from '../runtime/orchestration/types'
import {
  beginLifecycleWriteTransaction,
  commitLifecycleWriteTransaction,
  rollbackLifecycleWriteTransaction
} from '../runtime/orchestration/db/lifecycle-transition'
import {
  checkSessionNativeOperationLedger,
  sameSessionNativeRow,
  type SessionNativeOperationLedger
} from './session-native-operation-domain'

export type SessionNativeRetirementTicket = Readonly<{ kind: 'session_native_retirement' }>
export type SessionNativeRetirementResult = Readonly<{
  status: 'RETIRED' | 'ALREADY_RETIRED' | 'CLEANUP_SKIPPED_IDENTITY_CHANGED' | 'QUARANTINED'
  firstError?: unknown
  cleanupError?: unknown
}>
type Retirement = {
  runtime: OrcaRuntimeService
  ledger: SessionNativeOperationLedger
  isCurrentSlot: () => boolean
  identitiesMatch: () => boolean
  result?: SessionNativeRetirementResult
  retiredTask?: TaskRow
  retiredDispatch?: DispatchContextRow
}
const tickets = new WeakMap<SessionNativeRetirementTicket, Retirement>()
const skipped = (): SessionNativeRetirementResult =>
  Object.freeze({ status: 'CLEANUP_SKIPPED_IDENTITY_CHANGED' })

export function createSessionNativeRetirementTicket(
  runtime: OrcaRuntimeService,
  ledger: SessionNativeOperationLedger,
  checks: { isCurrentSlot: () => boolean; identitiesMatch: () => boolean }
): SessionNativeRetirementTicket {
  // The original ledger may already be stale; retirement must decide under its write lock.
  const ticket = Object.freeze({ kind: 'session_native_retirement' as const })
  tickets.set(ticket, { runtime, ledger, ...checks })
  return ticket
}

function matchesRetired(state: Retirement): boolean {
  const { runtime, ledger } = state
  if (
    runtime.getOrchestrationDb() !== ledger.db ||
    !state.isCurrentSlot() ||
    !state.identitiesMatch()
  ) {
    return false
  }
  if (
    !sameSessionNativeRow(ledger.run, ledger.db.getRun(ledger.run.id)) ||
    ledger.db.getCurrentRunForPane(ledger.run.coordinator_pane_key!)?.id !== ledger.run.id
  ) {
    return false
  }
  if (!ledger.task) {
    return true
  }
  if (
    !state.retiredTask ||
    !sameSessionNativeRow(state.retiredTask, ledger.db.getTask(ledger.task.id))
  ) {
    return false
  }
  const rows = ledger.db.db
    .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ?')
    .all(ledger.task.id) as DispatchContextRow[]
  return state.retiredDispatch
    ? rows.length === 1 && sameSessionNativeRow(state.retiredDispatch, rows[0])
    : rows.length === 0
}

export function retireSessionNativeOperation(
  ticket: SessionNativeRetirementTicket,
  reason: string
): SessionNativeRetirementResult {
  const state = tickets.get(ticket)
  if (!state) {
    return skipped()
  }
  if (
    state.result?.status === 'QUARANTINED' ||
    state.result?.status === 'CLEANUP_SKIPPED_IDENTITY_CHANGED'
  ) {
    return state.result
  }
  const { runtime, ledger } = state
  const db = ledger.db
  if (db.db.isTransaction) {
    state.result = Object.freeze({
      status: 'QUARANTINED',
      firstError: new Error('Retirement requires an outermost lifecycle transaction')
    })
    return state.result
  }
  let transaction: ReturnType<typeof beginLifecycleWriteTransaction>
  try {
    transaction = beginLifecycleWriteTransaction(db.db, 'session_native_retire')
  } catch (firstError) {
    state.result = Object.freeze({ status: 'QUARANTINED', firstError })
    return state.result
  }
  try {
    if (state.result?.status === 'RETIRED') {
      const result = matchesRetired(state)
        ? Object.freeze({ status: 'ALREADY_RETIRED' as const })
        : skipped()
      commitLifecycleWriteTransaction(db.db, transaction)
      return result
    }
    if (
      !state.isCurrentSlot() ||
      !state.identitiesMatch() ||
      !checkSessionNativeOperationLedger(runtime, ledger)
    ) {
      commitLifecycleWriteTransaction(db.db, transaction)
      state.result = skipped()
      return state.result
    }
    if (ledger.task) {
      const expectedStatus = ledger.dispatch ? 'dispatched' : 'ready'
      if (
        ledger.task.status !== expectedStatus ||
        (ledger.dispatch && !['pending', 'dispatched'].includes(ledger.dispatch.status))
      ) {
        commitLifecycleWriteTransaction(db.db, transaction)
        state.result = skipped()
        return state.result
      }
      // The enclosing lock and complete dispatch-set comparison make the existing terminal writer exact.
      db.updateTaskStatus(ledger.task.id, 'failed', reason)
      state.retiredTask = db.getTask(ledger.task.id)
      state.retiredDispatch = ledger.dispatch
        ? db.getDispatchContextById(ledger.dispatch.id)
        : undefined
      if (
        !state.retiredTask ||
        state.retiredTask.status !== 'failed' ||
        (ledger.dispatch &&
          (state.retiredDispatch?.status !== 'failed' ||
            !state.retiredDispatch.capability_revoked_at))
      ) {
        throw new Error('Session native retirement terminal snapshot is unavailable')
      }
    }
    commitLifecycleWriteTransaction(db.db, transaction)
    state.result = Object.freeze({ status: 'RETIRED' })
    return state.result
  } catch (firstError) {
    let cleanupError: unknown
    try {
      rollbackLifecycleWriteTransaction(db.db, transaction)
    } catch (error) {
      cleanupError = error
    }
    state.result = Object.freeze({
      status: 'QUARANTINED',
      firstError,
      ...(cleanupError !== undefined ? { cleanupError } : {})
    })
    return state.result
  }
}
