import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { realpathSync } from 'node:fs'
import type { LocalRunRecordsScope } from '../../shared/local-run-records'
import type { OrchestrationDb } from '../runtime/orchestration/db'
import type { RpcContext } from '../runtime/rpc/core'
import type { RunAssignmentController } from './controller'
import type { TaskReceiptLink } from './task-receipt-storage'

export type TaskReceiptSessionDependencies = {
  enabled?: boolean
  db: OrchestrationDb
  databasePath: string
  controller: RunAssignmentController
  event: IpcMainInvokeEvent
  contents: WebContents
  context: RpcContext
  callerTerminalHandle: string
  testPolicy?: { kind: 'injected_test_policy'; current(scope: LocalRunRecordsScope): string | null }
  confirm(detail: LocalRunRecordsScope & { spec: string; meaning: string }): Promise<boolean>
  subscribeInvalidation(listener: () => void): () => void
  now?: () => number
}
export type TaskReceiptOperation = {
  scope: LocalRunRecordsScope
  snapshot: string
  params: unknown
  epoch: number
  expires: number
  state: 'prepared' | 'committed' | 'failed'
  link?: TaskReceiptLink
  timer?: ReturnType<typeof setTimeout>
}

export function taskReceiptDatabaseIdentity(d: TaskReceiptSessionDependencies): string {
  if (d.context.runtime.getOrchestrationDb() !== d.db) {
    throw new Error('Receipt writer mismatch')
  }
  const file = d.db.db
    .prepare('PRAGMA database_list')
    .all()
    .find((row) => row.name === 'main')?.file
  if (file !== d.databasePath) {
    throw new Error('Receipt database mismatch')
  }
  const identity = realpathSync.native(d.databasePath)
  return process.platform === 'win32' ? identity.toLowerCase() : identity
}

export function taskReceiptScopeSnapshot(
  d: TaskReceiptSessionDependencies,
  scope: LocalRunRecordsScope
): string | null {
  if (d.context.runtime.getOrchestrationDb() !== d.db) {
    return null
  }
  const policy = d.testPolicy?.current(scope)
  if (!policy) {
    return null
  }
  const view = d.controller.records(d.event, scope)
  if (view.status !== 'ready') {
    return null
  }
  const state = d.db.db
    .prepare(`SELECT run_incarnation FROM run_project_assignment_state
    WHERE run_id=? AND revision=? AND current_project_id=?`)
    .get(scope.runId, view.revision, scope.projectId)
  const run = d.db.getRun(scope.runId)
  if (!state || !run || run.legacy !== 0 || run.home_database !== 'this_database') {
    return null
  }
  return JSON.stringify([
    policy,
    view.revision,
    state.run_incarnation,
    run.consumer_generation,
    run.coordinator_handle,
    run.coordinator_pane_key
  ])
}
