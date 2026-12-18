import type Database from '../../../../sqlite/sync-database'

export const NATIVE_TASK_COMMIT_CAPACITY = 1024

// Opt-in prerequisite only; normal OrchestrationDb construction never installs it.
export function installNativeTaskCommitSchema(db: Database.Database): void {
  if (db.isTransaction) {
    throw new Error('Native Task journal installation requires an outermost transaction')
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const existing = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'native_task_commit_state'"
      )
      .get()
    if (existing) {
      const state = db
        .prepare(
          'SELECT schema_version AS version FROM native_task_commit_state WHERE singleton = 1'
        )
        .get()
      const components = db
        .prepare(
          "SELECT COUNT(*) AS count FROM sqlite_master WHERE (type = 'table' AND name = 'native_task_commit_log') OR (type = 'trigger' AND name = 'native_task_commit_status')"
        )
        .get()
      if (!state || components?.count !== 2) {
        throw new Error('Native Task journal schema is incomplete')
      }
      if (state.version !== 1) {
        throw new Error('Native Task journal schema is unsupported')
      }
      db.exec('COMMIT')
      return
    }
    const orphaned = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('native_task_commit_log', 'native_task_commit_status') LIMIT 1"
      )
      .get()
    if (orphaned) {
      throw new Error('Native Task journal schema is incomplete')
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS native_task_commit_state (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        schema_version INTEGER NOT NULL DEFAULT 1,
        dropped INTEGER NOT NULL DEFAULT 0 CHECK (dropped >= 0)
      );
      INSERT OR IGNORE INTO native_task_commit_state (singleton) VALUES (1);
      CREATE TABLE IF NOT EXISTS native_task_commit_log (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        run_id TEXT NOT NULL,
        previous_status TEXT NOT NULL,
        status TEXT NOT NULL,
        observed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      CREATE TRIGGER IF NOT EXISTS native_task_commit_status
      AFTER UPDATE OF status ON tasks WHEN OLD.status IS NOT NEW.status
      BEGIN
        UPDATE native_task_commit_state SET dropped = dropped + 1
          WHERE singleton = 1 AND
            (SELECT COUNT(*) FROM native_task_commit_log) >= ${NATIVE_TASK_COMMIT_CAPACITY};
        INSERT INTO native_task_commit_log (task_id, run_id, previous_status, status)
          SELECT NEW.id, NEW.run_id, OLD.status, NEW.status
          WHERE (SELECT COUNT(*) FROM native_task_commit_log) < ${NATIVE_TASK_COMMIT_CAPACITY};
      END;
    `)
    db.exec('COMMIT')
  } catch (error) {
    if (db.isTransaction) {
      db.exec('ROLLBACK')
    }
    throw error
  }
}
