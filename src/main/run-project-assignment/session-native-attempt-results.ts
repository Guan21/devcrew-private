import { createHash } from 'node:crypto'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { runLifecycleWriteTransaction } from '../runtime/orchestration/db/lifecycle-write-transaction-runner'
import type {
  SessionNativeAttemptResult,
  SessionNativeAttemptSelector,
  SessionNativeAttemptSnapshot
} from '../../shared/session-native-attempt-result'

export const nativeResultUnavailable = (): SessionNativeAttemptResult => ({
  availability: 'NOT_PROVEN',
  reason: 'PROVIDER_TURN_BINDING_UNAVAILABLE'
})

// Isolated local results never become generic Worker reports or remote observation facets.
export class SessionNativeAttemptResults {
  constructor(private readonly db: OrchestrationDb) {
    db.db.exec(`CREATE TABLE IF NOT EXISTS session_native_attempt_results (
      attempt_id TEXT PRIMARY KEY REFERENCES dispatch_contexts(id) ON DELETE CASCADE,
      task_id TEXT NOT NULL, run_id TEXT NOT NULL,
      project_id TEXT NOT NULL, workspace_id TEXT NOT NULL, payload TEXT NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS session_native_attempt_results_immutable
      BEFORE UPDATE ON session_native_attempt_results
      BEGIN SELECT RAISE(ABORT, 'native attempt result is immutable'); END;`)
  }

  write(snapshot: SessionNativeAttemptSnapshot, current: () => boolean): boolean {
    return runLifecycleWriteTransaction(this.db.db, 'native_attempt_result', () => {
      // Rejection may itself retire authority; retain those writes without a result snapshot.
      if (!current()) {
        return false
      }
      const dispatch = this.db.getDispatchContextById(snapshot.attemptId)
      const worker = this.db.getWorkerDispatch(snapshot.attemptId)
      if (
        !dispatch ||
        dispatch.run_id !== snapshot.runId ||
        dispatch.task_id !== snapshot.taskId ||
        dispatch.capability_revoked_at ||
        !['pending', 'dispatched'].includes(dispatch.status) ||
        this.db.getDispatchContext(snapshot.taskId)?.id !== snapshot.attemptId ||
        (worker && worker.state !== 'ready')
      ) {
        return false
      }
      const existing = this.read(snapshot)
      if (existing.availability === 'PROVEN') {
        const comparable = (value: SessionNativeAttemptSnapshot) =>
          JSON.stringify(
            Object.entries(value)
              .filter(([key]) => key !== 'receivedAt')
              .sort(([a], [b]) => a.localeCompare(b))
          )
        if (comparable(existing.snapshot) !== comparable(snapshot)) {
          throw new Error('NATIVE_COMPLETION_CONFLICT')
        }
        return true
      }
      this.db.db
        .prepare(`INSERT INTO session_native_attempt_results
        (attempt_id, task_id, run_id, project_id, workspace_id, payload) VALUES (?, ?, ?, ?, ?, ?)`)
        .run(
          snapshot.attemptId,
          snapshot.taskId,
          snapshot.runId,
          snapshot.projectId,
          snapshot.workspaceId,
          JSON.stringify(snapshot)
        )
      return true
    })
  }

  read(selector: SessionNativeAttemptSelector): SessionNativeAttemptResult {
    const row = this.db.db
      .prepare(`SELECT result.payload FROM session_native_attempt_results result
      JOIN dispatch_contexts dispatch ON dispatch.id = result.attempt_id
        AND dispatch.task_id = result.task_id AND dispatch.run_id = result.run_id
      WHERE result.attempt_id = ? AND result.project_id = ? AND result.workspace_id = ?`)
      .get(selector.attemptId, selector.projectId, selector.workspaceId) as
      | { payload: string }
      | undefined
    if (!row) {
      return nativeResultUnavailable()
    }
    const snapshot = JSON.parse(row.payload) as SessionNativeAttemptSnapshot
    if (
      snapshot.attemptId !== selector.attemptId ||
      snapshot.projectId !== selector.projectId ||
      snapshot.workspaceId !== selector.workspaceId ||
      createHash('sha256').update(snapshot.result).digest('hex') !== snapshot.resultSha256
    ) {
      return nativeResultUnavailable()
    }
    return { availability: 'PROVEN', snapshot }
  }

  list(scope: { projectId: string; workspaceId: string }) {
    const rows = this.db.db
      .prepare(`SELECT attempt_id AS attemptId FROM session_native_attempt_results
      WHERE project_id = ? AND workspace_id = ? ORDER BY rowid DESC LIMIT 50`)
      .all(scope.projectId, scope.workspaceId) as { attemptId: string }[]
    return rows.flatMap(({ attemptId }) => {
      const result = this.read({ ...scope, attemptId })
      if (result.availability !== 'PROVEN') {
        return []
      }
      const snapshot = result.snapshot
      return [
        {
          attemptId,
          runId: snapshot.runId,
          taskId: snapshot.taskId,
          terminalState: snapshot.terminalState,
          receivedAt: snapshot.receivedAt
        }
      ]
    })
  }
}
