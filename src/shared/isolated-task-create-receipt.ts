import type { LocalRunRecordsScope } from './local-run-records'

export type TaskCreateReceipt = LocalRunRecordsScope & {
  version: 1
  operationId: string
  taskId: string
  runIncarnation: string
  provenance: 'main_logical_task_create'
  committed: true
}

export type IsolatedTaskReceiptResult =
  | { status: 'unavailable' | 'cancelled' | 'error' }
  | { status: 'ready'; authorization: 'injected_test_policy'; receipt: TaskCreateReceipt }

// No preload or production composition supplies this API.
export type IsolatedTaskReceiptApi = {
  authorization: 'injected_test_policy'
  prepare(args: LocalRunRecordsScope & { spec: string }): Promise<{ operationId: string } | null>
  commit(args: LocalRunRecordsScope & { operationId: string }): Promise<IsolatedTaskReceiptResult>
  read(args: LocalRunRecordsScope & { operationId: string }): Promise<IsolatedTaskReceiptResult>
  revoke(): Promise<void>
  onInvalidated(listener: () => void): () => void
}
