import { isAbsolute } from 'node:path'
import Database from '../sqlite/sync-database'
import type { Dependencies } from './assignment-controller-contracts'
import type { RunAssignmentView } from '../../shared/run-project-assignment'
import {
  RECORDED_TASK_STATUSES,
  type LocalRunRecords,
  type LocalRunRecordsScope,
  type RecordedTaskStatus
} from '../../shared/local-run-records'

export type ConfirmedRecordsScope = LocalRunRecordsScope & {
  revision: number
  runIncarnation: string
}

export function readDeclaredRunRecords(
  d: Dependencies,
  scope: LocalRunRecordsScope,
  view: () => RunAssignmentView,
  revalidate: () => boolean
): LocalRunRecords {
  const unavailable = (): LocalRunRecords => ({
    ...scope,
    status: 'unavailable',
    reason: 'scope_changed'
  })
  if (
    !d.inspectRun(scope.runId) ||
    !d.projects().some((project) => project.id === scope.projectId)
  ) {
    return unavailable()
  }
  const current = view(),
    state = d.ledger.state(scope.runId)
  if (current.status === 'revoked') {
    return { ...scope, status: 'revoked' }
  }
  if (current.status !== 'user_declared') {
    return { ...scope, status: 'unavailable', reason: 'reconfirmation_required' }
  }
  if (current.projectId !== scope.projectId || !state) {
    return unavailable()
  }
  if (!d.readRecords) {
    return { ...scope, status: 'unavailable', reason: 'source_disabled' }
  }
  try {
    const result = d.readRecords({
      ...scope,
      revision: state.revision,
      runIncarnation: state.runIncarnation
    })
    if (!revalidate()) {
      return unavailable()
    }
    const next = view()
    if (
      next.status !== 'user_declared' ||
      next.revision !== state.revision ||
      next.projectId !== scope.projectId ||
      result.projectId !== scope.projectId ||
      result.runId !== scope.runId
    ) {
      return unavailable()
    }
    return result
  } catch {
    return { ...scope, status: 'error' }
  }
}

// Independent connection excludes uncommitted outer transactions and released savepoints.
export class LocalRunRecordsReader {
  private readonly db: Database.Database
  constructor(file: string) {
    if (!isAbsolute(file)) {
      throw new Error('Records require an absolute database path')
    }
    this.db = new Database(file, { readonly: true, fileMustExist: true })
  }

  read(scope: ConfirmedRecordsScope): LocalRunRecords {
    const identity = { projectId: scope.projectId, runId: scope.runId }
    this.db.exec('BEGIN')
    try {
      if (
        this.db.prepare('SELECT version FROM run_project_assignment_schema WHERE id = 1').get()
          ?.version !== 3
      ) {
        return { ...identity, status: 'unavailable', reason: 'scope_changed' }
      }
      const state = this.db
        .prepare(`SELECT s.current_project_id, s.revision, s.run_incarnation
        FROM run_project_assignment_state s JOIN runs r ON r.id = s.run_id
        WHERE s.run_id = ? AND r.legacy = 0 AND r.home_database = 'this_database'`)
        .get(scope.runId)
      if (
        !state ||
        state.current_project_id !== scope.projectId ||
        state.revision !== scope.revision ||
        state.run_incarnation !== scope.runIncarnation
      ) {
        return { ...identity, status: 'unavailable', reason: 'scope_changed' }
      }
      const rows = this.db
        .prepare(`SELECT id, status FROM tasks WHERE run_id = ? ORDER BY created_at, id LIMIT 101`)
        .all(scope.runId)
      const tasks = rows.slice(0, 100).map((row) => {
        if (
          typeof row.id !== 'string' ||
          row.id.length > 256 ||
          /[\p{Cc}\p{Cf}]/u.test(row.id) ||
          !RECORDED_TASK_STATUSES.includes(row.status as RecordedTaskStatus)
        ) {
          throw new Error('Invalid task record')
        }
        return { taskId: row.id, recordedStatus: row.status as RecordedTaskStatus }
      })
      return {
        ...identity,
        status: 'ready',
        revision: scope.revision,
        association: 'user_declared',
        source: 'committed_local_database',
        taskProjectOwnership: 'unverified',
        agentIdentity: 'unavailable',
        executionIdentity: 'unavailable',
        tasks,
        truncated: rows.length > 100
      }
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  close(): void {
    this.db.close()
  }
}
