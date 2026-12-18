import type Database from '../../../sqlite/sync-database'
import {
  clearAssignmentHistory,
  maintainAssignmentAudit,
  purgeAssignmentProject,
  validateAssignmentWindow
} from './run-project-assignment-retention'

export type RunProjectAssignmentCommand = {
  requestId: string
  runId: string
  projectId: string
  action: 'assign' | 'revoke'
  applicationSessionId: string
  expectedRevision: number
  expectedRunIncarnation: string
  issuedAt: string
  expiresAt: string
}

export type RunProjectAssignmentRecord = {
  sequence: number
  requestId: string
  runId: string
  projectId: string
  action: 'assign' | 'revoke'
  provenance: 'user_declared'
  applicationSessionId: string
  revision: number
  supersedesRevision: number
  schemaVersion: 1
  createdAt: string
}

export type RunProjectAssignmentState = {
  runId: string
  revision: number
  currentProjectId: string | null
  everAssociated: boolean
  historyKnown: boolean
  runIncarnation: string
}

const COLUMNS = `sequence, request_id AS requestId, run_id AS runId, project_id AS projectId,
  action, provenance, application_session_id AS applicationSessionId, revision,
  supersedes_revision AS supersedesRevision, schema_version AS schemaVersion, created_at AS createdAt`

function identifier(value: string, name: string): void {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > 256 ||
    [...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  ) {
    throw new Error(`Invalid ${name}`)
  }
}

function counter(value: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${name}`)
  }
}

// Storage only: neither a session pseudonym nor a Project reference proves consent or execution.
export class RunProjectAssignmentLedger {
  private readonly now: () => number
  constructor(
    private readonly db: Database.Database,
    options: { now?: () => number } = {}
  ) {
    this.now = options.now ?? Date.now
  }

  // Duplicate receipts are available only within the original, content-bound request window.
  append(command: RunProjectAssignmentCommand): RunProjectAssignmentRecord {
    for (const key of [
      'requestId',
      'runId',
      'projectId',
      'applicationSessionId',
      'expectedRunIncarnation'
    ] as const) {
      identifier(command[key], key)
    }
    counter(command.expectedRevision, 'revision')
    if (command.expectedRevision === Number.MAX_SAFE_INTEGER) {
      throw new Error('Invalid revision')
    }
    if (command.action !== 'assign' && command.action !== 'revoke') {
      throw new Error('Invalid action')
    }
    const now = this.now()
    validateAssignmentWindow(command.issuedAt, command.expiresAt, now)
    if (this.db.isTransaction) {
      throw new Error('Assignment requires an outermost transaction')
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const run = this.db
        .prepare('SELECT legacy, home_database FROM runs WHERE id = ?')
        .get(command.runId)
      if (!run || run.legacy !== 0 || run.home_database !== 'this_database') {
        throw new Error('Run must exist in the same local database and be non-legacy')
      }
      const incarnation = this.state(command.runId)?.runIncarnation
      if (!incarnation || incarnation !== command.expectedRunIncarnation) {
        throw new Error('Assignment Run incarnation conflict')
      }
      const duplicate = this.db
        .prepare(`SELECT ${COLUMNS}, issued_at AS issuedAt, expires_at AS expiresAt
        FROM run_project_assignment_log WHERE request_id = ?`)
        .get(command.requestId) as
        | (RunProjectAssignmentRecord & { issuedAt: string; expiresAt: string })
        | undefined
      let result: RunProjectAssignmentRecord
      if (duplicate) {
        if (
          duplicate.runId !== command.runId ||
          duplicate.projectId !== command.projectId ||
          duplicate.action !== command.action ||
          duplicate.applicationSessionId !== command.applicationSessionId ||
          duplicate.supersedesRevision !== command.expectedRevision ||
          duplicate.issuedAt !== command.issuedAt ||
          duplicate.expiresAt !== command.expiresAt
        ) {
          throw new Error('Conflicting assignment request ID')
        }
        result = this.db
          .prepare(`SELECT ${COLUMNS} FROM run_project_assignment_log WHERE request_id = ?`)
          .get(command.requestId) as RunProjectAssignmentRecord
      } else {
        const previous = this.state(command.runId)
        if (!previous) {
          throw new Error('Assignment history is unknown')
        }
        if (previous.revision !== command.expectedRevision) {
          throw new Error('Assignment revision conflict')
        }
        if (command.action === 'revoke' && previous.currentProjectId !== command.projectId) {
          throw new Error('Revoke must name the current assignment')
        }
        const revision = command.expectedRevision + 1
        this.db
          .prepare(`INSERT INTO run_project_assignment_log
          (request_id, run_id, project_id, action, application_session_id, revision, supersedes_revision,
            issued_at, expires_at, created_at, run_incarnation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(
            command.requestId,
            command.runId,
            command.projectId,
            command.action,
            command.applicationSessionId,
            revision,
            command.expectedRevision,
            command.issuedAt,
            command.expiresAt,
            new Date(now).toISOString(),
            command.expectedRunIncarnation
          )
        const updated = this.db
          .prepare(`UPDATE run_project_assignment_state SET revision = ?, current_project_id = ?,
          ever_associated = 1 WHERE run_id = ? AND revision = ?`)
          .run(
            revision,
            command.action === 'assign' ? command.projectId : null,
            command.runId,
            command.expectedRevision
          )
        if (Number(updated.changes) !== 1) {
          throw new Error('Assignment revision conflict')
        }
        result = this.db
          .prepare(`SELECT ${COLUMNS} FROM run_project_assignment_log WHERE request_id = ?`)
          .get(command.requestId) as RunProjectAssignmentRecord
      }
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      if (this.db.isTransaction) {
        this.db.exec('ROLLBACK')
      }
      throw error
    }
  }

  current(runId: string): RunProjectAssignmentState | undefined {
    return this.state(runId)
  }

  state(runId: string): RunProjectAssignmentState | undefined {
    identifier(runId, 'runId')
    const row = this.db
      .prepare(`SELECT run_id AS runId, revision, current_project_id AS currentProjectId,
      ever_associated AS everAssociated, history_known AS historyKnown, run_incarnation AS runIncarnation
      FROM run_project_assignment_state WHERE run_id = ?`)
      .get(runId)
    return row
      ? ({
          ...row,
          everAssociated: row.everAssociated === 1,
          historyKnown: row.historyKnown === 1
        } as RunProjectAssignmentState)
      : undefined
  }

  maintenance(params: { before?: string } = {}): { deletedAuditRecords: number } {
    return maintainAssignmentAudit(this.db, this.now(), params)
  }

  purgeProject(projectId: string): { deletedAuditRecords: number; revokedAssignments: number } {
    identifier(projectId, 'projectId')
    return purgeAssignmentProject(this.db, projectId)
  }

  clearHistory(
    runId: string,
    expectedRevision: number,
    expectedRunIncarnation: string
  ): { deletedAuditRecords: number } {
    identifier(runId, 'runId')
    counter(expectedRevision, 'revision')
    identifier(expectedRunIncarnation, 'expectedRunIncarnation')
    return clearAssignmentHistory(this.db, runId, expectedRevision, expectedRunIncarnation)
  }

  history(params: {
    runId: string
    afterSequence?: number
    limit: number
  }): RunProjectAssignmentRecord[] {
    identifier(params.runId, 'runId')
    const after = params.afterSequence ?? 0
    counter(after, 'sequence')
    if (!Number.isSafeInteger(params.limit) || params.limit < 1 || params.limit > 100) {
      throw new Error('Invalid history limit')
    }
    return this.db
      .prepare(`SELECT ${COLUMNS} FROM run_project_assignment_log
      WHERE run_id = ? AND sequence > ? ORDER BY revision LIMIT ?`)
      .all(params.runId, after, params.limit) as RunProjectAssignmentRecord[]
  }
}
