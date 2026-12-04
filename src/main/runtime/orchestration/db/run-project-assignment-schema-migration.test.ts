import { afterEach, describe, expect, it, vi } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { RunProjectAssignmentLedger } from './run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from './run-project-assignment-schema'

const NOW = Date.parse('2026-02-01T00:00:00.000Z')

describe('optional assignment migration preserves A1 declarations', () => {
  const connections: Database.Database[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    connections.splice(0).forEach((db) => db.close())
  })
  function a1() {
    const db = new Database(':memory:')
    connections.push(db)
    db.exec(`PRAGMA user_version = 17;
      CREATE TABLE runs (id TEXT PRIMARY KEY, legacy INTEGER, home_database TEXT);
      INSERT INTO runs VALUES ('run', 0, 'this_database'), ('unknown', 0, 'this_database');
      CREATE TABLE run_project_assignment_log (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, request_id TEXT UNIQUE NOT NULL,
        run_id TEXT NOT NULL, project_id TEXT NOT NULL, action TEXT NOT NULL,
        provenance TEXT NOT NULL DEFAULT 'user_declared', application_session_id TEXT NOT NULL,
        revision INTEGER NOT NULL, supersedes_revision INTEGER NOT NULL,
        schema_version INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT '2026-01-01T00:00:00.000Z', UNIQUE(run_id, revision));
      INSERT INTO run_project_assignment_log
        (request_id,run_id,project_id,action,application_session_id,revision,supersedes_revision)
        VALUES ('first','run','a','assign','a1-session',1,0),('second','run','a','revoke','a1-session',2,1);`)
    return db
  }

  it('preserves exact A1 rows and establishes monotonic state through revoke and expired audit', () => {
    const db = a1()
    const before = db.prepare('SELECT * FROM run_project_assignment_log ORDER BY sequence').all()
    installRunProjectAssignmentSchema(db)
    const ledger = new RunProjectAssignmentLedger(db, { now: () => NOW })
    const after = db
      .prepare(
        'SELECT sequence, request_id, run_id, project_id, action, provenance, application_session_id, revision, supersedes_revision, schema_version, created_at FROM run_project_assignment_log ORDER BY sequence'
      )
      .all()
    expect(after).toEqual(before)
    expect(ledger.state('run')).toMatchObject({
      runId: 'run',
      revision: 2,
      currentProjectId: null,
      everAssociated: true,
      historyKnown: true
    })
    expect(ledger.state('unknown')).toMatchObject({ historyKnown: false })
    expect(ledger.maintenance()).toEqual({ deletedAuditRecords: 2 })
    expect(
      ledger.append({
        requestId: 'new',
        runId: 'run',
        projectId: 'b',
        action: 'assign',
        applicationSessionId: 'new-session',
        expectedRevision: 2,
        expectedRunIncarnation: ledger.state('run')!.runIncarnation,
        issuedAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + 1000).toISOString()
      }).revision
    ).toBe(3)
    expect(db.pragma('user_version', { simple: true })).toBe(17)
    expect(db.prepare('SELECT version FROM run_project_assignment_schema').get()?.version).toBe(3)
    installRunProjectAssignmentSchema(db)
    expect(ledger.state('run')?.revision).toBe(3)
  })

  it('purges A1 orphan audit without recreating deleted Run state', () => {
    const db = a1()
    db.exec(`CREATE TRIGGER run_project_assignment_no_delete BEFORE DELETE ON run_project_assignment_log
      BEGIN SELECT RAISE(ABORT, 'Assignment journal is append-only'); END;`)
    db.exec("DELETE FROM runs WHERE id = 'run'")
    installRunProjectAssignmentSchema(db)
    const ledger = new RunProjectAssignmentLedger(db)
    expect(ledger.state('run')).toBeUndefined()
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
    expect(ledger.state('unknown')).toMatchObject({ historyKnown: false })
  })

  it('upgrades optional v2 state without changing revision or association facts', () => {
    const db = a1()
    installRunProjectAssignmentSchema(db)
    db.exec(`DROP TRIGGER run_project_assignment_run_created;
      DROP TRIGGER run_project_assignment_validate_insert;
      ALTER TABLE run_project_assignment_state DROP COLUMN run_incarnation;
      ALTER TABLE run_project_assignment_log DROP COLUMN run_incarnation;
      UPDATE run_project_assignment_schema SET version = 2;`)
    installRunProjectAssignmentSchema(db)
    const ledger = new RunProjectAssignmentLedger(db)
    expect(ledger.state('run')).toMatchObject({
      revision: 2,
      everAssociated: true,
      historyKnown: true
    })
    expect(ledger.state('run')?.runIncarnation).toMatch(/^[a-f0-9]{32}$/)
    expect(db.prepare('SELECT version FROM run_project_assignment_schema').get()?.version).toBe(3)
  })

  it('marks incomplete A1 history unknown while preserving its revision high-water', () => {
    const db = a1()
    db.exec('DELETE FROM run_project_assignment_log WHERE revision = 1')
    installRunProjectAssignmentSchema(db)
    const ledger = new RunProjectAssignmentLedger(db)
    expect(ledger.state('run')).toMatchObject({ revision: 2, historyKnown: false })
    ledger.clearHistory('run', 2, ledger.state('run')!.runIncarnation)
    expect(ledger.state('run')).toMatchObject({ revision: 2, historyKnown: false })
  })

  it('rolls back every schema change and A1 row if migration commit fails', () => {
    const db = a1()
    const original = db.exec.bind(db)
    vi.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        throw new Error('migration commit failed')
      }
      original(sql)
    })
    expect(() => installRunProjectAssignmentSchema(db)).toThrow('migration commit failed')
    expect(db.isTransaction).toBe(false)
    expect(
      db.prepare("SELECT name FROM sqlite_master WHERE name = 'run_project_assignment_state'").get()
    ).toBeUndefined()
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM run_project_assignment_log').get()?.count
    ).toBe(2)
    expect(
      (db.pragma('table_info(run_project_assignment_log)') as { name: string }[]).some(
        (c) => c.name === 'issued_at'
      )
    ).toBe(false)
    vi.restoreAllMocks()
    installRunProjectAssignmentSchema(db)
    expect(new RunProjectAssignmentLedger(db).state('run')?.revision).toBe(2)
  })

  it('rolls back manual purge and restores append-only guard after an SQL failure', () => {
    const db = a1()
    installRunProjectAssignmentSchema(db)
    db.exec(`CREATE TEMP TRIGGER reject_purge BEFORE DELETE ON run_project_assignment_log
      BEGIN SELECT RAISE(ABORT, 'purge failed'); END`)
    const ledger = new RunProjectAssignmentLedger(db, { now: () => NOW })
    expect(() => ledger.clearHistory('run', 2, ledger.state('run')!.runIncarnation)).toThrow(
      'purge failed'
    )
    expect(() => ledger.maintenance()).toThrow('purge failed')
    expect(() => ledger.purgeProject('a')).toThrow('purge failed')
    expect(ledger.history({ runId: 'run', limit: 100 })).toHaveLength(2)
    expect(ledger.state('run')?.revision).toBe(2)
    db.exec('DROP TRIGGER reject_purge')
    expect(() => db.exec('DELETE FROM run_project_assignment_log')).toThrow(/append-only/)
    expect(ledger.clearHistory('run', 2, ledger.state('run')!.runIncarnation)).toEqual({
      deletedAuditRecords: 2
    })
  })

  it('rejects future optional schema versions without touching data', () => {
    const db = a1()
    db.exec(
      'CREATE TABLE run_project_assignment_schema (id INTEGER PRIMARY KEY, version INTEGER); INSERT INTO run_project_assignment_schema VALUES (1,99)'
    )
    expect(() => installRunProjectAssignmentSchema(db)).toThrow(/version/i)
    expect(
      db.prepare('SELECT COUNT(*) AS count FROM run_project_assignment_log').get()?.count
    ).toBe(2)
  })
})
