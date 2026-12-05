import { randomUUID } from 'node:crypto'
import { makePaneKey } from '../../shared/stable-pane-id'
import type { SessionNativeAttemptSnapshot } from '../../shared/session-native-attempt-result'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { DispatchContextRow, TaskRow } from '../runtime/orchestration/types'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import { sameSessionNativeRow } from './session-native-operation-domain'
import type { SessionNativeAttemptResults } from './session-native-attempt-results'

// These private identities own a QA transport, never a PTY, hook or Worker capability.
export function createSessionNativeStructuredLedger(
  db: OrchestrationDb,
  d: { current(): boolean; prompt: string }
) {
  if (!d.current() || db.db.isTransaction) {
    throw new Error('STRUCTURED_LEDGER_UNAVAILABLE')
  }
  const coordinator = `qa-structured-coordinator:${randomUUID()}`
  const pane = () => makePaneKey(randomUUID(), randomUUID())
  const run = Object.freeze(
    db.createRun({
      objective: d.prompt,
      coordinatorHandle: coordinator,
      coordinatorPaneKey: pane()
    })
  )
  let task: TaskRow | undefined
  let dispatch: DispatchContextRow | undefined
  let attempt:
    | Readonly<{
        runId: string
        taskId: string
        attemptId: string
        agentInstanceId: string
        generation: number
        requestId: string
      }>
    | undefined
  let retired = false
  const rowsCurrent = (): boolean => {
    if (
      !sameSessionNativeRow(run, db.getRun(run.id)) ||
      db.getCurrentRunForPane(run.coordinator_pane_key!)?.id !== run.id
    ) {
      return false
    }
    if (!task || !sameSessionNativeRow(task, db.getTask(task.id))) {
      return false
    }
    const rows = db.db
      .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ?')
      .all(task.id) as DispatchContextRow[]
    if (
      rows.length !== (dispatch ? 1 : 0) ||
      (dispatch && !sameSessionNativeRow(dispatch, rows[0]))
    ) {
      return false
    }
    return !db.db
      .prepare(`SELECT 1 AS linked FROM dispatch_contexts d WHERE d.task_id = ? AND (
      EXISTS (SELECT 1 FROM worker_dispatches w WHERE w.dispatch_id = d.id) OR
      EXISTS (SELECT 1 FROM federated_dispatches f WHERE f.dispatch_id = d.id) OR
      EXISTS (SELECT 1 FROM worker_terminal_resources r WHERE r.owner_dispatch_id = d.id OR r.origin_dispatch_id = d.id)
    ) UNION ALL SELECT 1 FROM remote_dispatch_attachments WHERE task_id = ? LIMIT 1`)
      .get(task.id, task.id)
  }
  const current = () => !retired && d.current() && rowsCurrent()
  if (!d.current()) {
    throw new Error('STRUCTURED_LEDGER_REVOKED')
  }
  task = db.createTask({
    spec: d.prompt,
    runId: run.id,
    createdByTerminalHandle: coordinator,
    createdByPaneKey: run.coordinator_pane_key!,
    createdByProcessIncarnation: coordinator,
    createdByRunGeneration: run.consumer_generation
  })
  return {
    current,
    dispatch(requestId: string, generation: number) {
      if (
        !current() ||
        attempt ||
        !requestId ||
        !Number.isSafeInteger(generation) ||
        generation < 1
      ) {
        throw new Error('STRUCTURED_DISPATCH_UNAVAILABLE')
      }
      return runLifecycleWriteTransaction(db.db, 'qa_structured_dispatch', () => {
        if (!current()) {
          throw new Error('STRUCTURED_LEDGER_REVOKED')
        }
        const agentInstanceId = `qa-structured:${randomUUID()}`
        dispatch = db.createDispatchContext({
          taskId: task!.id,
          assigneeHandle: agentInstanceId,
          assigneePaneKey: pane(),
          processIncarnation: agentInstanceId,
          creator: {
            kind: 'terminal',
            handle: coordinator,
            paneKey: run.coordinator_pane_key!,
            processIncarnation: coordinator
          },
          maxDepth: 1
        })
        task = db.getTask(task!.id)!
        attempt = Object.freeze({
          runId: run.id,
          taskId: task.id,
          attemptId: dispatch.id,
          agentInstanceId,
          generation,
          requestId
        })
        if (!current()) {
          throw new Error('STRUCTURED_LEDGER_REVOKED')
        }
        return attempt
      })
    },
    finalize(
      results: SessionNativeAttemptResults,
      snapshot: SessionNativeAttemptSnapshot
    ): boolean {
      if (
        !attempt ||
        Object.entries(attempt).some(
          ([key, value]) => snapshot[key as keyof typeof snapshot] !== value
        )
      ) {
        return false
      }
      return runLifecycleWriteTransaction(db.db, 'qa_structured_finalize', () => {
        if (!current() || !dispatch || !['pending', 'dispatched'].includes(dispatch.status)) {
          return false
        }
        if (!results.write(snapshot, current)) {
          return false
        }
        if (!current()) {
          throw new Error('STRUCTURED_FINALIZATION_REVOKED')
        }
        db.updateTaskStatus(
          task!.id,
          snapshot.terminalState === 'succeeded' ? 'completed' : 'failed',
          snapshot.result
        )
        task = db.getTask(task!.id)!
        dispatch = db.getDispatchContextById(dispatch.id)!
        return true
      })
    },
    retire(reason: string) {
      if (retired) {
        return
      }
      runLifecycleWriteTransaction(db.db, 'qa_structured_retire', () => {
        if (rowsCurrent() && task && ['ready', 'dispatched'].includes(task.status)) {
          db.updateTaskStatus(task.id, 'failed', reason)
          task = db.getTask(task.id)!
          if (dispatch) {
            dispatch = db.getDispatchContextById(dispatch.id)!
          }
        }
      })
      retired = true
    }
  }
}
