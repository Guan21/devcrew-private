import type DatabaseType from '../sqlite/sync-database'
import Database from '../sqlite/sync-database'
import type { TaskCreateReceipt } from '../../shared/isolated-task-create-receipt'

export type TaskReceiptLink = {
  operation_id: string
  task_id: string
  project_id: string
  run_id: string
  run_incarnation: string
  revision: number
  run_identity: string
  policy_version: string
  session_id: string
  document_epoch: number
  created_at: number
  expires_at: number
}
const COLUMNS =
  'operation_id, task_id, project_id, run_id, run_incarnation, revision, run_identity, policy_version, session_id, document_epoch, created_at, expires_at'

// Explicit isolated installation only; never imported by normal DB open or application bootstrap.
export function installIsolatedTaskReceiptSchema(db: DatabaseType.Database): void {
  if (db.isTransaction) {
    throw new Error('Receipt schema requires an outer transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS task_create_receipt_schema (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL)'
    )
    const version = db
      .prepare('SELECT version FROM task_create_receipt_schema WHERE id=1')
      .get()?.version
    if (version !== undefined && version !== 1) {
      throw new Error('Unsupported receipt schema')
    }
    if (version === undefined) {
      db.exec(`CREATE TABLE task_create_receipts (
        operation_id TEXT PRIMARY KEY, task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL, run_id TEXT NOT NULL, run_incarnation TEXT NOT NULL,
        revision INTEGER NOT NULL, run_identity TEXT NOT NULL, policy_version TEXT NOT NULL,
        session_id TEXT NOT NULL, document_epoch INTEGER NOT NULL,
        created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL CHECK(expires_at > created_at));
        INSERT INTO task_create_receipt_schema VALUES (1,1)`)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

export function insertTaskReceipt(db: DatabaseType.Database, link: TaskReceiptLink): void {
  if (!db.isTransaction) {
    throw new Error('Task linkage requires the Task transaction')
  }
  db.prepare(`INSERT INTO task_create_receipts (${COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    link.operation_id,
    link.task_id,
    link.project_id,
    link.run_id,
    link.run_incarnation,
    link.revision,
    link.run_identity,
    link.policy_version,
    link.session_id,
    link.document_epoch,
    link.created_at,
    link.expires_at
  )
}

export class TaskReceiptReader {
  private readonly db: DatabaseType.Database
  constructor(file: string) {
    this.db = new Database(file, { readonly: true, fileMustExist: true })
  }

  read(expected: TaskReceiptLink): TaskCreateReceipt | null {
    this.db.exec('BEGIN')
    try {
      if (
        this.db.prepare('SELECT version FROM task_create_receipt_schema WHERE id=1').get()
          ?.version !== 1
      ) {
        return null
      }
      const row = this.db
        .prepare(`SELECT ${COLUMNS.split(', ')
          .map((c) => `r.${c}`)
          .join(', ')}
        FROM task_create_receipts r JOIN tasks t ON t.id=r.task_id AND t.run_id=r.run_id
        WHERE r.operation_id=?`)
        .get(expected.operation_id)
      if (!row || Object.entries(expected).some(([key, value]) => row[key] !== value)) {
        return null
      }
      return {
        version: 1,
        operationId: expected.operation_id,
        taskId: expected.task_id,
        projectId: expected.project_id,
        runId: expected.run_id,
        runIncarnation: expected.run_incarnation,
        provenance: 'main_logical_task_create',
        committed: true
      }
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  close(): void {
    this.db.close()
  }
}
