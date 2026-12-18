import { afterEach, describe, expect, it } from 'vitest'
import Database from '../../../sqlite/sync-database'
import { RunProjectAssignmentLedger } from './run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from './run-project-assignment-schema'

const DAY = 86_400_000
const START = Date.parse('2026-01-01T00:00:00.000Z')

describe('assignment state survives bounded audit retention', () => {
  const connections: Database.Database[] = []
  afterEach(() => connections.splice(0).forEach((db) => db.close()))
  function setup() {
    const db = new Database(':memory:')
    connections.push(db)
    db.exec(`CREATE TABLE runs (id TEXT PRIMARY KEY, legacy INTEGER, home_database TEXT);
      INSERT INTO runs VALUES ('old-unknown', 0, 'this_database');`)
    installRunProjectAssignmentSchema(db)
    db.exec("INSERT INTO runs VALUES ('run', 0, 'this_database')")
    let now = START
    const ledger = new RunProjectAssignmentLedger(db, { now: () => now })
    const command = {
      requestId: 'one',
      runId: 'run',
      projectId: 'a',
      action: 'assign' as const,
      applicationSessionId: 'session',
      expectedRevision: 0,
      expectedRunIncarnation: ledger.state('run')!.runIncarnation,
      issuedAt: new Date(START).toISOString(),
      expiresAt: new Date(START + DAY).toISOString()
    }
    return {
      db,
      ledger,
      command,
      advance: (days: number) => {
        now = START + days * DAY
      }
    }
  }

  it('retains current state and monotonic ABA revision after every audit receipt expires', () => {
    const { db, ledger, command, advance } = setup()
    const first = ledger.append(command)
    advance(15)
    expect(ledger.maintenance()).toEqual({ deletedAuditRecords: 1 })
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
    expect(ledger.current('run')).toMatchObject({ revision: first.revision, currentProjectId: 'a' })
    expect(ledger.state('run')).toMatchObject({
      runId: 'run',
      revision: 1,
      currentProjectId: 'a',
      everAssociated: true,
      historyKnown: true
    })
    expect(() => ledger.append(command)).toThrow(/expired/i)
    const next = {
      ...command,
      requestId: 'two',
      projectId: 'b',
      expectedRevision: 1,
      issuedAt: new Date(START + 15 * DAY).toISOString(),
      expiresAt: new Date(START + 16 * DAY).toISOString()
    }
    expect(ledger.append(next).revision).toBe(2)
    expect(() => ledger.append({ ...next, requestId: 'stale', expectedRevision: 0 })).toThrow(
      /revision/i
    )
    const revoked = ledger.append({
      ...next,
      requestId: 'three',
      action: 'revoke',
      expectedRevision: 2
    })
    advance(31)
    ledger.maintenance()
    const restarted = new RunProjectAssignmentLedger(db, { now: () => START + 31 * DAY })
    expect(restarted.current('run')).toMatchObject({
      revision: revoked.revision,
      currentProjectId: null
    })
    expect(restarted.state('run')).toMatchObject({
      revision: 3,
      currentProjectId: null,
      everAssociated: true,
      historyKnown: true
    })
  })

  it('rejects expired, future, malformed and overlong request windows before writes or replay', () => {
    const { ledger, command } = setup()
    for (const change of [
      { issuedAt: 'bad' },
      { expiresAt: 'bad' },
      { issuedAt: new Date(START + 1).toISOString() },
      { expiresAt: new Date(START).toISOString() },
      { expiresAt: new Date(START + 15 * DAY).toISOString() }
    ]) {
      expect(() => ledger.append({ ...command, ...change })).toThrow(/request|expir|issued/i)
    }
    expect(ledger.state('run')?.revision).toBe(0)
  })

  it('preserves unknown history and clears deleted Run state without making a new assignment', () => {
    const { db, ledger, command } = setup()
    expect(ledger.state('old-unknown')).toMatchObject({
      historyKnown: false,
      everAssociated: false,
      revision: 0
    })
    ledger.append(command)
    db.exec("DELETE FROM runs WHERE id = 'run'")
    expect(ledger.current('run')).toBeUndefined()
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
    expect(() => ledger.append({ ...command, requestId: 'deleted', expectedRevision: 1 })).toThrow(
      /Run/
    )
    expect(ledger.state('run')).toBeUndefined()
  })

  it('clears only one Run audit after CAS without resetting state or accepting replay', () => {
    const { db, ledger, command } = setup()
    db.exec("INSERT INTO runs VALUES ('other', 0, 'this_database')")
    ledger.append(command)
    ledger.append({
      ...command,
      requestId: 'other',
      runId: 'other',
      expectedRunIncarnation: ledger.state('other')!.runIncarnation
    })
    expect(() => ledger.clearHistory('run', 0, command.expectedRunIncarnation)).toThrow(/revision/i)
    expect(ledger.clearHistory('run', 1, command.expectedRunIncarnation)).toEqual({
      deletedAuditRecords: 1
    })
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
    expect(
      ledger.history({
        runId: 'other',
        limit: 100
      })
    ).toHaveLength(1)
    expect(ledger.state('run')).toMatchObject({
      revision: 1,
      everAssociated: true,
      historyKnown: true
    })
    expect(() => ledger.append(command)).toThrow(/revision/i)
    expect(() => db.exec('DELETE FROM run_project_assignment_log')).toThrow(/append-only/)
  })

  it('refuses legacy writers and mismatched journal revisions without splitting durable state', () => {
    const { db, ledger, command } = setup()
    expect(() =>
      db
        .prepare(`INSERT INTO run_project_assignment_log
      (request_id,run_id,project_id,action,application_session_id,revision,supersedes_revision)
      VALUES ('legacy','run','a','assign','old',1,0)`)
        .run()
    ).toThrow(/envelope|window/)
    expect(() =>
      db
        .prepare(`INSERT INTO run_project_assignment_log
      (request_id,run_id,project_id,action,application_session_id,revision,supersedes_revision,issued_at,expires_at,run_incarnation)
      VALUES ('forged','run','a','assign','old',5,4,?,?,?)`)
        .run(command.issuedAt, command.expiresAt, command.expectedRunIncarnation)
    ).toThrow(/revision/)
    expect(ledger.state('run')?.revision).toBe(0)
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
  })

  it('purges removed Project identifiers and advances affected CAS while retaining association facts', () => {
    const { db, ledger, command } = setup()
    db.exec("INSERT INTO runs VALUES ('other', 0, 'this_database')")
    ledger.append(command)
    ledger.append({
      ...command,
      requestId: 'other',
      runId: 'other',
      expectedRunIncarnation: ledger.state('other')!.runIncarnation,
      projectId: 'b'
    })
    expect(ledger.purgeProject('a')).toEqual({ deletedAuditRecords: 1, revokedAssignments: 1 })
    expect(ledger.state('run')).toMatchObject({
      revision: 2,
      currentProjectId: null,
      everAssociated: true,
      historyKnown: true
    })
    expect(ledger.state('other')).toMatchObject({ revision: 1, currentProjectId: 'b' })
    expect(ledger.history({ runId: 'run', limit: 100 })).toEqual([])
    expect(() => ledger.append({ ...command, requestId: 'pending', expectedRevision: 1 })).toThrow(
      /revision/i
    )
    expect(
      ledger.append({ ...command, requestId: 'fresh', projectId: 'b', expectedRevision: 2 })
        .revision
    ).toBe(3)
  })

  it('rejects an unexpired request after deleting and recreating the same Run identifier', () => {
    const { db, ledger, command } = setup()
    ledger.append(command)
    db.exec(
      "DELETE FROM runs WHERE id = 'run'; INSERT INTO runs VALUES ('run', 0, 'this_database')"
    )
    expect(() => ledger.append(command)).toThrow(/incarnation/i)
    const current = ledger.state('run')!
    expect(current.runIncarnation).not.toBe(command.expectedRunIncarnation)
    expect(
      ledger.append({ ...command, expectedRunIncarnation: current.runIncarnation }).revision
    ).toBe(1)
    expect(() => ledger.clearHistory('run', 1, command.expectedRunIncarnation)).toThrow(
      /incarnation/i
    )
  })

  it('refuses early cleanup, enclosing transactions and arbitrary audit deletion', () => {
    const { db, ledger, command } = setup()
    ledger.append(command)
    expect(() => ledger.maintenance({ before: new Date(START).toISOString() })).toThrow(
      /retention|cutoff/i
    )
    expect(() => db.exec('DELETE FROM run_project_assignment_log')).toThrow(/append-only/)
    db.exec('BEGIN IMMEDIATE')
    expect(() => ledger.maintenance()).toThrow(/transaction/i)
    db.exec('ROLLBACK')
    expect(ledger.history({ runId: 'run', limit: 100 })).toHaveLength(1)
  })
})
