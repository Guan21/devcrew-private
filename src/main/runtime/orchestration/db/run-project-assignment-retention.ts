import type Database from '../../../sqlite/sync-database'

export const ASSIGNMENT_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

export function assignmentTimestamp(value: string, name: string): number {
  const timestamp = typeof value === 'string' ? Date.parse(value) : Number.NaN
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) {
    throw new Error(`Invalid ${name}`)
  }
  return timestamp
}

export function validateAssignmentWindow(issuedAt: string, expiresAt: string, now: number): void {
  const issued = assignmentTimestamp(issuedAt, 'request issuedAt')
  const expiry = assignmentTimestamp(expiresAt, 'request expiresAt')
  if (issued > now || expiry <= issued || expiry - issued > ASSIGNMENT_RETENTION_MS) {
    throw new Error('Invalid assignment request window')
  }
  if (expiry <= now || issued <= now - ASSIGNMENT_RETENTION_MS) {
    throw new Error('Assignment request expired')
  }
}

export const ASSIGNMENT_DELETE_GUARD = `CREATE TRIGGER run_project_assignment_no_delete
  BEFORE DELETE ON run_project_assignment_log
  WHEN EXISTS (SELECT 1 FROM runs WHERE id = OLD.run_id) BEGIN
  SELECT RAISE(ABORT, 'Assignment journal is append-only'); END;`

// Main owns authorization; this storage API only enforces the minimum retention window.
export function maintainAssignmentAudit(
  db: Database.Database,
  now: number,
  params: { before?: string } = {}
): { deletedAuditRecords: number } {
  const cutoff =
    params.before === undefined
      ? now - ASSIGNMENT_RETENTION_MS
      : assignmentTimestamp(params.before, 'retention cutoff')
  if (!Number.isFinite(now) || cutoff > now - ASSIGNMENT_RETENTION_MS) {
    throw new Error('Assignment retention cutoff is too recent')
  }
  if (db.isTransaction) {
    throw new Error('Assignment maintenance requires an outermost transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec('DROP TRIGGER run_project_assignment_no_delete')
    const result = db
      .prepare('DELETE FROM run_project_assignment_log WHERE created_at <= ?')
      .run(new Date(cutoff).toISOString())
    db.exec(ASSIGNMENT_DELETE_GUARD)
    db.exec('COMMIT')
    return { deletedAuditRecords: Number(result.changes) }
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

export function clearAssignmentHistory(
  db: Database.Database,
  runId: string,
  expectedRevision: number,
  expectedRunIncarnation: string
): { deletedAuditRecords: number } {
  if (db.isTransaction) {
    throw new Error('Assignment cleanup requires an outermost transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const state = db
      .prepare(
        'SELECT revision, run_incarnation AS runIncarnation FROM run_project_assignment_state WHERE run_id = ?'
      )
      .get(runId)
    if (!state || state.revision !== expectedRevision) {
      throw new Error('Assignment revision conflict')
    }
    if (state.runIncarnation !== expectedRunIncarnation) {
      throw new Error('Assignment Run incarnation conflict')
    }
    db.exec('DROP TRIGGER run_project_assignment_no_delete')
    const result = db.prepare('DELETE FROM run_project_assignment_log WHERE run_id = ?').run(runId)
    db.exec(ASSIGNMENT_DELETE_GUARD)
    db.exec('COMMIT')
    return { deletedAuditRecords: Number(result.changes) }
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}

export function purgeAssignmentProject(
  db: Database.Database,
  projectId: string
): { deletedAuditRecords: number; revokedAssignments: number } {
  if (db.isTransaction) {
    throw new Error('Assignment purge requires an outermost transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    if (
      db
        .prepare(`SELECT run_id FROM run_project_assignment_state
      WHERE current_project_id = ? AND revision >= ? LIMIT 1`)
        .get(projectId, Number.MAX_SAFE_INTEGER)
    ) {
      throw new Error('Assignment revision exhausted')
    }
    const changed = db
      .prepare(`UPDATE run_project_assignment_state
      SET current_project_id = NULL, revision = revision + 1 WHERE current_project_id = ?`)
      .run(projectId)
    db.exec('DROP TRIGGER run_project_assignment_no_delete')
    const removed = db
      .prepare('DELETE FROM run_project_assignment_log WHERE project_id = ?')
      .run(projectId)
    db.exec(ASSIGNMENT_DELETE_GUARD)
    db.exec('COMMIT')
    return {
      deletedAuditRecords: Number(removed.changes),
      revokedAssignments: Number(changed.changes)
    }
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
