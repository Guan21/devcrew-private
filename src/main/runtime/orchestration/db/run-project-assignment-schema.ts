import type Database from '../../../sqlite/sync-database'
import { ASSIGNMENT_DELETE_GUARD } from './run-project-assignment-retention'

// Optional feature schema has its own version; it never claims the database-wide user_version.
export function installRunProjectAssignmentSchema(db: Database.Database): void {
  if (db.isTransaction) {
    throw new Error('Assignment schema requires an outermost transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS run_project_assignment_schema (
      id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS run_project_assignment_log (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT NOT NULL UNIQUE,
      run_id TEXT NOT NULL, project_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK (action IN ('assign', 'revoke')),
      provenance TEXT NOT NULL DEFAULT 'user_declared' CHECK (provenance = 'user_declared'),
      application_session_id TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK (revision > 0),
      supersedes_revision INTEGER NOT NULL CHECK (supersedes_revision = revision - 1),
      schema_version INTEGER NOT NULL DEFAULT 1 CHECK (schema_version = 1),
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
      UNIQUE (run_id, revision));`)
    const version = db
      .prepare('SELECT version FROM run_project_assignment_schema WHERE id = 1')
      .get()?.version
    if (version !== undefined && version !== 2 && version !== 3) {
      throw new Error('Unsupported assignment schema version')
    }
    if (version === undefined) {
      db.exec('DROP TRIGGER IF EXISTS run_project_assignment_no_delete')
      db.exec(`DELETE FROM run_project_assignment_log WHERE NOT EXISTS (SELECT 1 FROM runs WHERE id = run_id);
        ALTER TABLE run_project_assignment_log ADD COLUMN issued_at TEXT;
        ALTER TABLE run_project_assignment_log ADD COLUMN expires_at TEXT;
        CREATE TABLE run_project_assignment_state (
          run_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK (revision >= 0),
          current_project_id TEXT, ever_associated INTEGER NOT NULL CHECK (ever_associated IN (0,1)),
          history_known INTEGER NOT NULL CHECK (history_known IN (0,1)));
        INSERT INTO run_project_assignment_state
          SELECT run_id, MAX(revision),
            (SELECT CASE WHEN action = 'assign' THEN project_id END FROM run_project_assignment_log latest
              WHERE latest.run_id = journal.run_id ORDER BY revision DESC LIMIT 1),
            MAX(CASE WHEN action = 'assign' THEN 1 ELSE 0 END),
            CASE WHEN MIN(revision) = 1 AND COUNT(*) = MAX(revision) THEN 1 ELSE 0 END
          FROM run_project_assignment_log journal GROUP BY run_id;
        INSERT OR IGNORE INTO run_project_assignment_state
          SELECT id, 0, NULL, 0, 0 FROM runs;
        INSERT INTO run_project_assignment_schema VALUES (1, 2);`)
    }
    if (version === undefined || version === 2) {
      db.exec(`ALTER TABLE run_project_assignment_state ADD COLUMN run_incarnation TEXT;
        UPDATE run_project_assignment_state SET run_incarnation = lower(hex(randomblob(16)));
        ALTER TABLE run_project_assignment_log ADD COLUMN run_incarnation TEXT;
        UPDATE run_project_assignment_schema SET version = 3 WHERE id = 1;
        DROP TRIGGER IF EXISTS run_project_assignment_run_created;
        DROP TRIGGER IF EXISTS run_project_assignment_validate_insert;`)
    }
    db.exec(`CREATE TRIGGER IF NOT EXISTS run_project_assignment_run_created
      AFTER INSERT ON runs BEGIN
        INSERT OR IGNORE INTO run_project_assignment_state VALUES (NEW.id, 0, NULL, 0, 1, lower(hex(randomblob(16))));
      END;
      CREATE TRIGGER IF NOT EXISTS run_project_assignment_no_replace
      BEFORE INSERT ON run_project_assignment_log
      WHEN EXISTS (SELECT 1 FROM run_project_assignment_log WHERE sequence = NEW.sequence)
        OR EXISTS (SELECT 1 FROM run_project_assignment_log WHERE request_id = NEW.request_id)
        OR EXISTS (SELECT 1 FROM run_project_assignment_log WHERE run_id = NEW.run_id AND revision = NEW.revision)
      BEGIN SELECT RAISE(ABORT, 'Assignment journal is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS run_project_assignment_no_update
      BEFORE UPDATE ON run_project_assignment_log BEGIN
        SELECT RAISE(ABORT, 'Assignment journal is append-only'); END;
      CREATE TRIGGER IF NOT EXISTS run_project_assignment_validate_insert
      BEFORE INSERT ON run_project_assignment_log BEGIN
        SELECT CASE
          WHEN EXISTS (SELECT 1 FROM run_project_assignment_log WHERE request_id = NEW.request_id
            OR sequence = NEW.sequence OR (run_id = NEW.run_id AND revision = NEW.revision))
            THEN RAISE(ABORT, 'Assignment journal is append-only')
          WHEN NEW.issued_at IS NULL OR NEW.expires_at IS NULL OR julianday(NEW.issued_at) IS NULL
            OR julianday(NEW.expires_at) IS NULL OR NEW.expires_at <= NEW.issued_at
            OR julianday(NEW.expires_at) - julianday(NEW.issued_at) > 14
            THEN RAISE(ABORT, 'Assignment request envelope is required')
          WHEN NEW.run_incarnation IS NULL OR NOT EXISTS (SELECT 1 FROM run_project_assignment_state
            WHERE run_id = NEW.run_id AND run_incarnation = NEW.run_incarnation)
            THEN RAISE(ABORT, 'Assignment Run incarnation conflict')
          WHEN NOT EXISTS (SELECT 1 FROM run_project_assignment_state
            WHERE run_id = NEW.run_id AND revision = NEW.supersedes_revision)
            THEN RAISE(ABORT, 'Assignment revision conflict') END;
      END;
      CREATE TRIGGER IF NOT EXISTS run_project_assignment_run_deleted AFTER DELETE ON runs BEGIN
        DELETE FROM run_project_assignment_log WHERE run_id = OLD.id;
        DELETE FROM run_project_assignment_state WHERE run_id = OLD.id;
      END;
      CREATE INDEX IF NOT EXISTS run_project_assignment_log_retention ON run_project_assignment_log(created_at);
      CREATE INDEX IF NOT EXISTS run_project_assignment_log_run_sequence ON run_project_assignment_log(run_id, sequence);`)
    db.exec('DROP TRIGGER IF EXISTS run_project_assignment_no_delete')
    if (
      !db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = 'run_project_assignment_no_delete'"
        )
        .get()
    ) {
      db.exec(ASSIGNMENT_DELETE_GUARD)
    }
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
