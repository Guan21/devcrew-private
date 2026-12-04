import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import { ORCHESTRATION_MESSAGE_METHODS } from '../runtime/rpc/methods/orchestration/messaging/message-methods'
import type { RpcContext } from '../runtime/rpc/core'
import Database from '../sqlite/sync-database'
import { RunAssignmentController } from './controller'
import { LocalRunRecordsReader, type ConfirmedRecordsScope } from './local-run-records'

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const close of cleanups.splice(0).toReversed()) {
    close()
  }
})

// Document/runtime/catalog/confirmation/clock inputs are injected, never Project Task permission.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'task-create-records-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'orchestration.db')
  const db = new OrchestrationDb(file)
  cleanups.push(() => {
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    db.close()
  })
  installRunProjectAssignmentSchema(db.db)
  const run = db.createRun({
    objective: 'private objective',
    coordinatorHandle: 'creator',
    coordinatorPaneKey: 'pane'
  })
  const ledger = new RunProjectAssignmentLedger(db.db)
  const reader = new LocalRunRecordsReader(file)
  const observer = new Database(file, { readonly: true, fileMustExist: true })
  cleanups.push(
    () => reader.close(),
    () => observer.close()
  )
  const runtime = {
    getOrchestrationDb: () => db,
    getTerminalPaneKey: (handle: string) => (handle === 'creator' ? 'pane' : null),
    getOrchestrationDispatchAuthority: () => ({
      paneKey: 'pane',
      processIncarnation: 'bookkeeping-only'
    })
  }
  const method = ORCHESTRATION_MESSAGE_METHODS.find((m) => m.name === 'orchestration.taskCreate')!
  function createTask() {
    const params = method.params!.parse({
      spec: 'private spec token',
      taskTitle: 'private title',
      run: run.id,
      callerTerminalHandle: 'creator'
    })
    return (
      method.handler(params, { runtime } as unknown as RpcContext) as {
        task: { id: string; run_id: string; status: string }
      }
    ).task
  }
  const committedTask = (id: string) =>
    observer.prepare('SELECT id FROM tasks WHERE id = ?').get(id)
  const readRecords = vi.fn((scope: ConfirmedRecordsScope) => reader.read(scope))
  let now = Date.now()
  function owner() {
    const frame = { url: 'file:///isolated-candidate/index.html' }
    const contents = Object.assign(new EventEmitter(), {
      mainFrame: frame,
      session: {},
      getURL: () => contents.mainFrame.url,
      isDestroyed: () => false
    })
    let invalidate = () => {}
    const controller = new RunAssignmentController({
      window: { webContents: contents, isDestroyed: () => false } as never,
      exactURL: frame.url,
      enabled: () => true,
      profile: 'isolated-development',
      ledger,
      listRunIds: () => [run.id],
      inspectRun: (id) => (id === run.id ? 'injected-local-eligibility' : null),
      projects: () => ['p-a', 'p-b'].map((id) => ({ id, label: id })),
      subscribeCatalog: (listener) => {
        invalidate = listener
        return () => {}
      },
      confirm: async () => true,
      readRecords,
      now: () => now
    })
    cleanups.push(() => controller.dispose())
    contents.emit('did-finish-load')
    const event = { sender: contents, senderFrame: frame } as never
    const scope = (projectId = 'p-a') => ({ runId: run.id, projectId })
    async function change(projectId = 'p-a', action = 'assign') {
      const s = controller.select(event, scope(projectId))
      return controller.mutate(event, { selectionId: s.selectionId, action })
    }
    return { controller, contents, event, scope, change, invalidate: () => invalidate() }
  }
  const confirmedScope = (projectId = 'p-a'): ConfirmedRecordsScope => {
    const state = ledger.state(run.id)!
    return {
      runId: run.id,
      projectId,
      revision: state.revision,
      runIncarnation: state.runIncarnation
    }
  }
  return {
    db,
    file,
    reader,
    run,
    ledger,
    createTask,
    committedTask,
    owner,
    readRecords,
    confirmedScope,
    advance: () => {
      now += 60_001
    }
  }
}

function expectNoTaskFact(value: unknown, taskId: string) {
  expect(value).toMatchObject({
    status: 'ready',
    taskRecords: 'unavailable',
    taskRecordsReason: 'missing_task_project_authority',
    taskProjectOwnership: 'unverified',
    agentIdentity: 'unavailable',
    executionIdentity: 'unavailable'
  })
  expect(value).not.toHaveProperty('tasks')
  expect(value).not.toHaveProperty('receipt')
  expect(value).not.toHaveProperty('count')
  expect(JSON.stringify(value)).not.toContain(taskId)
  expect(JSON.stringify(value)).not.toMatch(/private|bookkeeping|task.started|EXECUTED_BY/)
}

it('commits the real taskCreate handler result without granting Project receipt reads', async () => {
  const f = fixture(),
    o = f.owner()
  await o.change()
  const before = o.controller.records(o.event, o.scope())
  const task = f.createTask()
  expect(task).toMatchObject({ run_id: f.run.id, status: 'ready' })
  expect(f.committedTask(task.id)).toMatchObject({ id: task.id })
  const enumeration = vi.spyOn(f.db, 'listTasks')
  const view = o.controller.records(o.event, o.scope())
  expect(view).toEqual(before)
  expectNoTaskFact(view, task.id)
  expect(enumeration).not.toHaveBeenCalled()
  expect(
    f.db.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'native_task_commit_%'").all()
  ).toEqual([])
})

it.each(['COMMIT', 'ROLLBACK'] as const)(
  'does not treat a nested savepoint release as Project authority before or after outer %s',
  async (finish) => {
    const f = fixture(),
      o = f.owner()
    await o.change()
    f.db.db.exec('BEGIN IMMEDIATE; SAVEPOINT task_operation')
    const task = f.createTask()
    expect(f.db.getTask(task.id)?.id).toBe(task.id)
    expect(f.committedTask(task.id)).toBeUndefined()
    f.db.db.exec('RELEASE task_operation')
    expect(f.committedTask(task.id)).toBeUndefined()
    expectNoTaskFact(o.controller.records(o.event, o.scope()), task.id)
    f.db.db.exec(finish)
    expect(Boolean(f.committedTask(task.id))).toBe(finish === 'COMMIT')
    expectNoTaskFact(o.controller.records(o.event, o.scope()), task.id)
  }
)

it('rolls back a nested Task while the outer owner commits other logical work', async () => {
  const f = fixture(),
    o = f.owner()
  await o.change()
  f.db.db.exec('BEGIN IMMEDIATE; SAVEPOINT task_operation')
  const removed = f.createTask()
  f.db.db.exec('ROLLBACK TO task_operation; RELEASE task_operation')
  const retained = f.createTask()
  f.db.db.exec('COMMIT')
  expect(f.committedTask(removed.id)).toBeUndefined()
  expect(f.committedTask(retained.id)).toMatchObject({ id: retained.id })
  expectNoTaskFact(o.controller.records(o.event, o.scope()), retained.id)
})

it('denies foreign scopes and old revisions after Project switch ABA and revoke', async () => {
  const f = fixture(),
    o = f.owner()
  await o.change()
  const old = f.confirmedScope(),
    task = f.createTask()
  expect(o.controller.records(o.event, o.scope('p-b')).status).toBe('unavailable')
  expect(f.reader.read({ ...old, runId: 'foreign-run' }).status).toBe('unavailable')
  expect(f.reader.read({ ...old, runIncarnation: 'old' }).status).toBe('unavailable')
  await o.change('p-b')
  expect(f.reader.read(old).status).toBe('unavailable')
  expectNoTaskFact(o.controller.records(o.event, o.scope('p-b')), task.id)
  await o.change('p-a')
  expect(f.reader.read(old).status).toBe('unavailable')
  await o.change('p-a', 'revoke')
  expect(o.controller.records(o.event, o.scope()).status).toBe('revoked')
  expect(f.reader.read(f.confirmedScope()).status).toBe('unavailable')
  expect(f.committedTask(task.id)).toMatchObject({ id: task.id })
})

it('retires old documents and Sessions; reopening the DB restores no Task authority', async () => {
  const f = fixture(),
    o = f.owner()
  await o.change()
  const task = f.createTask()
  o.contents.emit('did-start-navigation')
  expect(() => o.controller.records(o.event, o.scope())).toThrow('Assignment unavailable')
  o.contents.mainFrame = { url: o.contents.mainFrame.url }
  o.contents.emit('did-finish-load')
  expect(() => o.controller.records(o.event, o.scope())).toThrow('Assignment unavailable')
  const fresh = f.owner()
  expect(() => fresh.controller.records(o.event, fresh.scope())).toThrow('Assignment unavailable')
  expect(fresh.controller.records(fresh.event, fresh.scope())).toMatchObject({
    status: 'unavailable',
    reason: 'reconfirmation_required'
  })
  await fresh.change()
  expectNoTaskFact(fresh.controller.records(fresh.event, fresh.scope()), task.id)
  const reopened = new LocalRunRecordsReader(f.file)
  try {
    expectNoTaskFact(reopened.read(f.confirmedScope()), task.id)
  } finally {
    reopened.close()
  }
  fresh.contents.session = {}
  expect(() => fresh.controller.records(fresh.event, fresh.scope())).toThrow(
    'Assignment unavailable'
  )
})

it('discards a records response invalidated at delivery time', async () => {
  const f = fixture(),
    o = f.owner()
  await o.change()
  const task = f.createTask()
  f.readRecords.mockImplementationOnce((scope) => {
    const snapshot = f.reader.read(scope)
    o.invalidate()
    return snapshot
  })
  expect(o.controller.records(o.event, o.scope())).toMatchObject({ status: 'unavailable' })
  expect(o.controller.records(o.event, o.scope())).toMatchObject({
    status: 'unavailable',
    reason: 'reconfirmation_required'
  })
  expect(f.committedTask(task.id)).toMatchObject({ id: task.id })
})

it('does not upgrade an expired organizational selection into Task permission', async () => {
  const f = fixture(),
    o = f.owner()
  const selection = o.controller.select(o.event, o.scope())
  f.advance()
  await expect(
    o.controller.mutate(o.event, {
      selectionId: selection.selectionId,
      action: 'assign'
    })
  ).rejects.toThrow('Assignment unavailable')
  const task = f.createTask()
  expect(f.committedTask(task.id)).toMatchObject({ id: task.id })
  expect(o.controller.records(o.event, o.scope()).status).toBe('unavailable')
})
