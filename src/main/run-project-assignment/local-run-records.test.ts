import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { LocalRunRecordsReader } from './local-run-records'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0).toReversed()) {
    close()
  }
})

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'local-run-records-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'orchestration.db')
  const db = new OrchestrationDb(file)
  cleanup.push(() => db.close())
  installRunProjectAssignmentSchema(db.db)
  const run = db.createRun({
    objective: 'private objective',
    coordinatorHandle: 'local',
    coordinatorPaneKey: 'pane-a'
  })
  const other = db.createRun({
    objective: 'other project secret',
    coordinatorHandle: 'other',
    coordinatorPaneKey: 'pane-b'
  })
  const ledger = new RunProjectAssignmentLedger(db.db)
  function associate(projectId: string, action: 'assign' | 'revoke' = 'assign') {
    const state = ledger.state(run.id)!
    ledger.append({
      requestId: `request-${state.revision}`,
      runId: run.id,
      projectId,
      action,
      applicationSessionId: 'test-session',
      expectedRevision: state.revision,
      expectedRunIncarnation: state.runIncarnation,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    })
    return {
      projectId,
      runId: run.id,
      revision: state.revision + 1,
      runIncarnation: state.runIncarnation
    }
  }
  const reader = new LocalRunRecordsReader(file)
  cleanup.push(() => reader.close())
  return { db, run, other, ledger, file, reader, associate }
}

it('does not turn Run organization into permission to enumerate Task records', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  const task = f.db.createTask({
    runId: f.run.id,
    spec: 'private spec and token',
    taskTitle: 'private title'
  })
  f.db.createTask({ runId: f.other.id, spec: 'foreign task' })
  f.db.updateTaskStatus(task.id, 'completed', 'private result')
  const view = f.reader.read(scope)
  expect(view).toMatchObject({
    status: 'ready',
    projectId: 'p-a',
    runId: f.run.id,
    association: 'user_declared',
    source: 'committed_local_database',
    taskRecords: 'unavailable',
    taskRecordsReason: 'missing_task_project_authority',
    agentIdentity: 'unavailable',
    executionIdentity: 'unavailable',
    taskProjectOwnership: 'unverified'
  })
  expect(view).not.toHaveProperty('tasks')
  expect(view).not.toHaveProperty('truncated')
  expect(JSON.stringify(view)).not.toContain(task.id)
  expect(JSON.stringify(view)).not.toMatch(/private|foreign|spec|result|coordinator|token/)
})

it('does not expose Task state, counts or cross-workspace Dispatch bookkeeping through a Run declaration', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  const empty = f.reader.read(scope)
  const task = f.db.createTask({ runId: f.run.id, spec: 'private' })
  const dispatch = f.db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: 'other-workspace-worker',
    assigneePaneKey: 'other-workspace-pane',
    processIncarnation: 'other-incarnation',
    creator: { kind: 'system' },
    maxDepth: 4
  })
  expect(f.db.getTask(task.id)?.status).toBe('dispatched')
  expect(f.db.getDispatchContextById(dispatch.id)?.run_id).toBe(f.run.id)
  expect(f.reader.read(scope)).toEqual(empty)
  f.db.updateTaskStatus(task.id, 'completed', 'unverified result')
  expect(f.reader.read(scope)).toEqual(empty)
})

it('refuses wrong Project, old revision, replaced Run incarnation and revoked association', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  f.db.createTask({ runId: f.run.id, spec: 'not disclosed' })
  for (const patch of [
    { projectId: 'p-b' },
    { revision: 0 },
    { runIncarnation: 'old' },
    { runId: f.other.id }
  ]) {
    expect(f.reader.read({ ...scope, ...patch })).toMatchObject({ status: 'unavailable' })
  }
  f.associate('p-a', 'revoke')
  expect(f.reader.read(scope)).toMatchObject({ status: 'unavailable' })
  f.associate('p-b')
  expect(f.reader.read(scope)).toMatchObject({ status: 'unavailable' })
})

it('preserves only the declared Run snapshot over a read connection reopen', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  for (let i = 0; i < 101; i++) {
    f.db.createTask({ runId: f.run.id, spec: `private-${i}` })
  }
  const view = f.reader.read(scope)
  expect(view).toMatchObject({ status: 'ready', taskRecords: 'unavailable' })
  if (view.status !== 'ready') {
    throw new Error('Expected records')
  }
  expect(view).not.toHaveProperty('tasks')
  expect(view).not.toHaveProperty('truncated')
  const reopened = new LocalRunRecordsReader(f.file)
  try {
    expect(reopened.read(scope)).toEqual(view)
  } finally {
    reopened.close()
  }
})

it('does not report unavailable Task data as an empty Run', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  expect(f.reader.read(scope)).toMatchObject({
    status: 'ready',
    taskRecords: 'unavailable',
    taskRecordsReason: 'missing_task_project_authority'
  })
})

it('refuses an unsupported assignment schema without attempting to migrate it', () => {
  const f = fixture(),
    scope = f.associate('p-a')
  f.db.db.prepare('UPDATE run_project_assignment_schema SET version = 4 WHERE id = 1').run()
  expect(f.reader.read(scope)).toMatchObject({ status: 'unavailable' })
  expect(
    f.db.db.prepare('SELECT version FROM run_project_assignment_schema WHERE id = 1').get()?.version
  ).toBe(4)
})
