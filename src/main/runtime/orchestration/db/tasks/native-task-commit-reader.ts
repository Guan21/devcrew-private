import { isAbsolute } from 'node:path'
import Database from '../../../../sqlite/sync-database'
import type { TaskStatus } from '../../types'

export type NativeTaskCommitObservation = {
  sequence: number
  taskId: string
  runId: string
  previousStatus: TaskStatus
  status: TaskStatus
  observedAt: string
}

export type NativeTaskCommitSnapshot =
  | { availability: 'unavailable'; reason: 'not_installed' | 'journal_gap' | 'unsupported_schema' }
  | {
      availability: 'available'
      provenance: 'local_committed_task_status'
      observations: NativeTaskCommitObservation[]
    }

// A private independent read-only connection cannot see the writer's uncommitted savepoints.
export class NativeTaskCommitReader {
  private readonly db: Database.Database

  constructor(databasePath: string) {
    if (!isAbsolute(databasePath)) {
      throw new Error('An absolute file database path is required')
    }
    this.db = new Database(databasePath, { readonly: true, fileMustExist: true })
  }

  snapshot(afterSequence = 0, limit = 100): NativeTaskCommitSnapshot {
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) {
      throw new Error('Invalid sequence')
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new Error('Invalid limit')
    }
    this.db.exec('BEGIN')
    try {
      const installed = this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'native_task_commit_state'"
        )
        .get()
      if (!installed) {
        return { availability: 'unavailable', reason: 'not_installed' }
      }
      const state = this.db
        .prepare(
          'SELECT dropped, schema_version AS version FROM native_task_commit_state WHERE singleton = 1'
        )
        .get()
      if (state && state.version !== 1) {
        return { availability: 'unavailable', reason: 'unsupported_schema' }
      }
      const trigger = this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'native_task_commit_status'"
        )
        .get()
      if (!state || !trigger || state.dropped !== 0) {
        return { availability: 'unavailable', reason: 'journal_gap' }
      }
      const observations = this.db
        .prepare(`SELECT sequence, task_id AS taskId, run_id AS runId,
          previous_status AS previousStatus, status, observed_at AS observedAt
          FROM native_task_commit_log WHERE sequence > ? ORDER BY sequence LIMIT ?`)
        .all(afterSequence, limit) as NativeTaskCommitObservation[]
      return { availability: 'available', provenance: 'local_committed_task_status', observations }
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  // Neither a row transition nor mutable Run/Project declarations attest execution ownership.
  trustedExecutionFacts(): {
    availability: 'unavailable'
    reason: 'missing_independent_owner_epoch'
  } {
    return { availability: 'unavailable', reason: 'missing_independent_owner_epoch' }
  }

  close(): void {
    this.db.close()
  }
}
