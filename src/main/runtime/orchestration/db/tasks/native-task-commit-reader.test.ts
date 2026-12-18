import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db'
import { RunProjectAssignmentLedger } from '../run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../run-project-assignment-schema'
import { NativeTaskCommitReader } from './native-task-commit-reader'
import {
  installNativeTaskCommitSchema,
  NATIVE_TASK_COMMIT_CAPACITY
} from './native-task-commit-schema'

describe('opt-in committed Task row observation', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup()
    }
  })

  function fixture(install = true, assignment = false) {
    const directory = mkdtempSync(join(process.cwd(), '.native-task-commit-'))
    cleanups.push(() => rmSync(directory, { recursive: true, force: true }))
    const path = join(directory, 'orchestration.db')
    const writer = new OrchestrationDb(path)
    cleanups.push(() => writer.close())
    if (install) {
      installNativeTaskCommitSchema(writer.db)
    }
    if (assignment) {
      installRunProjectAssignmentSchema(writer.db)
    }
    const reader = new NativeTaskCommitReader(path)
    cleanups.push(() => reader.close())
    const run = writer.createRun({
      objective: 'private objective',
      coordinatorHandle: 'term',
      coordinatorPaneKey: 'pane'
    })
    const task = writer.createTask({ runId: run.id, spec: 'private task content' })
    return { writer, reader, run, task, path }
  }

  function observations(reader: NativeTaskCommitReader) {
    const snapshot = reader.snapshot()
    expect(snapshot.availability).toBe('available')
    if (snapshot.availability !== 'available') {
      throw new Error('Unavailable journal')
    }
    return snapshot.observations
  }

  it('remains absent under normal construction and exposes no trusted execution facts', () => {
    const { writer, reader } = fixture(false)
    expect(reader.snapshot()).toEqual({ availability: 'unavailable', reason: 'not_installed' })
    expect(
      writer.db
        .prepare("SELECT name FROM sqlite_master WHERE name = 'native_task_commit_log'")
        .get()
    ).toBeUndefined()
    expect(reader.trustedExecutionFacts()).toEqual({
      availability: 'unavailable',
      reason: 'missing_independent_owner_epoch'
    })
    expect(() => new NativeTaskCommitReader(':memory:')).toThrow('absolute file')
  })

  it('observes only the final outer COMMIT, never a released nested task savepoint', () => {
    const { writer, reader, task } = fixture()
    writer.db.exec('BEGIN IMMEDIATE')
    writer.updateTaskStatus(task.id, 'completed')
    expect(writer.getTask(task.id)?.status).toBe('completed')
    expect(observations(reader)).toEqual([])
    writer.db.exec('ROLLBACK')
    expect(writer.getTask(task.id)?.status).toBe('ready')
    expect(observations(reader)).toEqual([])
    writer.db.exec('BEGIN IMMEDIATE')
    writer.updateTaskStatus(task.id, 'completed')
    expect(observations(reader)).toEqual([])
    writer.db.exec('COMMIT')
    expect(observations(reader)).toMatchObject([
      { taskId: task.id, previousStatus: 'ready', status: 'completed' }
    ])
  })

  it('rolls back nested savepoint transitions even when the outer transaction commits', () => {
    const { writer, reader, task } = fixture()
    writer.db.exec('BEGIN IMMEDIATE')
    writer.db.exec('SAVEPOINT caller')
    writer.updateTaskStatus(task.id, 'failed')
    writer.db.exec('ROLLBACK TO caller')
    writer.db.exec('RELEASE caller')
    writer.db.exec('COMMIT')
    expect(observations(reader)).toEqual([])
  })

  it('deduplicates unchanged status and records reopening and recompletion as distinct transitions', () => {
    const { writer, reader, task, path } = fixture()
    writer.updateTaskStatus(task.id, 'completed')
    writer.updateTaskStatus(task.id, 'completed')
    writer.updateTaskStatus(task.id, 'completed', 'replacement private result')
    writer.updateTaskStatus(task.id, 'ready')
    writer.updateTaskStatus(task.id, 'completed')
    const rows = observations(reader)
    expect(rows.map((row) => [row.previousStatus, row.status])).toEqual([
      ['ready', 'completed'],
      ['completed', 'ready'],
      ['ready', 'completed']
    ])
    expect(new Set(rows.map((row) => row.sequence)).size).toBe(3)
    expect(reader.snapshot(rows[1].sequence)).toMatchObject({ observations: [rows[2]] })
    expect(JSON.stringify(rows)).not.toContain('private')
    const reopened = new NativeTaskCommitReader(path)
    try {
      expect(observations(reopened)).toEqual(rows)
    } finally {
      reopened.close()
    }
  })

  it('never upgrades actual Run rebinding, unbinding or Project assignment into trusted facts', () => {
    const { writer, reader, run, task } = fixture(true, true)
    writer.updateTaskStatus(task.id, 'completed')
    const unavailable = reader.trustedExecutionFacts()
    expect(unavailable.availability).toBe('unavailable')
    writer.bindRun({ runId: run.id, coordinatorHandle: 'term-b', coordinatorPaneKey: 'pane-b' })
    expect(writer.getRun(run.id)?.consumer_generation).toBeGreaterThan(run.consumer_generation)
    expect(reader.trustedExecutionFacts()).toEqual(unavailable)
    writer.createRun({
      objective: 'replacement',
      coordinatorHandle: 'term-b',
      coordinatorPaneKey: 'pane-b'
    })
    expect(writer.getRun(run.id)?.coordinator_pane_key).toBeNull()
    expect(reader.trustedExecutionFacts()).toEqual(unavailable)
    const ledger = new RunProjectAssignmentLedger(writer.db)
    const command = {
      requestId: 'a',
      runId: run.id,
      projectId: 'project-a',
      action: 'assign' as const,
      applicationSessionId: 'session',
      expectedRevision: 0,
      expectedRunIncarnation: ledger.state(run.id)!.runIncarnation,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    }
    ledger.append(command)
    expect(reader.trustedExecutionFacts()).toEqual(unavailable)
    ledger.append({ ...command, requestId: 'b', projectId: 'project-b', expectedRevision: 1 })
    expect(ledger.current(run.id)?.currentProjectId).toBe('project-b')
    expect(reader.trustedExecutionFacts()).toEqual(unavailable)
    ledger.append({
      ...command,
      requestId: 'c',
      projectId: 'project-b',
      action: 'revoke',
      expectedRevision: 2
    })
    expect(ledger.current(run.id)?.currentProjectId).toBeNull()
    expect(reader.trustedExecutionFacts()).toEqual(unavailable)
    expect(observations(reader)).toHaveLength(1)
  })

  it('keeps legacy and foreign-home rows unavailable as trusted execution', () => {
    const { writer, reader, run, task } = fixture()
    writer.db.prepare('UPDATE runs SET legacy = 1 WHERE id = ?').run(run.id)
    writer.updateTaskStatus(task.id, 'completed')
    expect(observations(reader)).toHaveLength(1)
    expect(reader.trustedExecutionFacts().availability).toBe('unavailable')
    writer.db
      .prepare("UPDATE runs SET legacy = 0, home_database = 'foreign' WHERE id = ?")
      .run(run.id)
    expect(reader.trustedExecutionFacts().availability).toBe('unavailable')
  })

  it('bounds storage and reports an explicit permanent gap when capacity is exhausted', () => {
    const { writer, reader, task } = fixture()
    writer.db.exec('BEGIN IMMEDIATE')
    const update = writer.db.prepare('UPDATE tasks SET status = ? WHERE id = ?')
    for (let index = 0; index <= NATIVE_TASK_COMMIT_CAPACITY; index++) {
      update.run(index % 2 === 0 ? 'completed' : 'ready', task.id)
    }
    expect(observations(reader)).toEqual([])
    writer.db.exec('COMMIT')
    expect(
      writer.db.prepare('SELECT COUNT(*) AS count FROM native_task_commit_log').get()?.count
    ).toBe(NATIVE_TASK_COMMIT_CAPACITY)
    expect(reader.snapshot()).toEqual({ availability: 'unavailable', reason: 'journal_gap' })
    expect(reader.snapshot(NATIVE_TASK_COMMIT_CAPACITY)).toEqual({
      availability: 'unavailable',
      reason: 'journal_gap'
    })
  })

  it('fails closed if journal state or the capture trigger disappears', () => {
    const { writer, reader } = fixture()
    writer.db.exec('DELETE FROM native_task_commit_state')
    expect(reader.snapshot()).toEqual({ availability: 'unavailable', reason: 'journal_gap' })
    writer.db.exec('INSERT INTO native_task_commit_state (singleton) VALUES (1)')
    writer.db.exec('DROP TRIGGER native_task_commit_status')
    expect(reader.snapshot()).toEqual({ availability: 'unavailable', reason: 'journal_gap' })
    expect(() => installNativeTaskCommitSchema(writer.db)).toThrow('incomplete')
  })

  it('rejects unsupported schema versions without resetting their state', () => {
    const { writer, reader } = fixture()
    writer.db.exec('UPDATE native_task_commit_state SET schema_version = 2')
    expect(reader.snapshot()).toEqual({ availability: 'unavailable', reason: 'unsupported_schema' })
    expect(() => installNativeTaskCommitSchema(writer.db)).toThrow('unsupported')
  })

  it('does not treat orphaned journal storage as a fresh installation', () => {
    const { writer, reader } = fixture()
    writer.db.exec('DROP TABLE native_task_commit_state')
    expect(reader.snapshot().availability).toBe('unavailable')
    expect(() => installNativeTaskCommitSchema(writer.db)).toThrow('incomplete')
  })
})
