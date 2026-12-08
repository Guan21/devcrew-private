import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import type { RpcContext } from '../runtime/rpc/core'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import Database from '../sqlite/sync-database'
import { RunAssignmentController } from './controller'
import { LocalRunRecordsReader } from './local-run-records'
import { IsolatedTaskReceiptSession } from './task-receipt-session'

// Explicit test policy, document, catalog, locality and confirmation injection; no real user approval.
export async function taskReceiptFixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'isolated-task-receipt-')))
  const file = join(root, 'orchestration.db'),
    db = new OrchestrationDb(file)
  installRunProjectAssignmentSchema(db.db)
  const run = db.createRun({
    objective: 'private objective',
    coordinatorHandle: 'creator',
    coordinatorPaneKey: 'pane'
  })
  const ledger = new RunProjectAssignmentLedger(db.db)
  const reader = new LocalRunRecordsReader(file),
    observer = new Database(file, { readonly: true })
  const frame = { url: 'file:///isolated-test/index.html' }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    session: {},
    getURL: () => contents.mainFrame.url,
    isDestroyed: () => false
  })
  const event = { sender: contents, senderFrame: frame } as never
  const listeners = new Set<() => void>()
  let catalogChanged = () => {},
    now = Date.now(),
    allowed = true,
    policyVersion = 'injected-policy-v1'
  const controller = new RunAssignmentController({
    window: { webContents: contents, isDestroyed: () => false } as never,
    exactURL: frame.url,
    enabled: () => true,
    profile: 'isolated-development',
    ledger,
    listRunIds: () => [run.id],
    inspectRun: (id) => (id === run.id ? 'test-local-eligibility' : null),
    projects: () => ['p-a', 'p-b'].map((id) => ({ id, label: id })),
    subscribeCatalog: (cb) => {
      catalogChanged = cb
      return () => {}
    },
    confirm: async () => true,
    readRecords: (scope) => reader.read(scope)
  })
  contents.emit('did-finish-load')
  async function assign(projectId = 'p-a', action = 'assign') {
    const s = controller.select(event, { projectId, runId: run.id })
    await controller.mutate(event, { selectionId: s.selectionId, action })
  }
  await assign()
  const context = {
    runtime: {
      getOrchestrationDb: () => db,
      getTerminalPaneKey: () => 'pane',
      getOrchestrationDispatchAuthority: () => null
    }
  } as unknown as RpcContext
  const confirm = vi.fn(async () => true)
  const sessions: IsolatedTaskReceiptSession[] = []
  function session(enabled = true, policy = true, writer = db) {
    const s = new IsolatedTaskReceiptSession({
      enabled,
      db: writer,
      databasePath: file,
      controller,
      event,
      contents: contents as never,
      context:
        writer === db
          ? context
          : ({
              runtime: { ...context.runtime, getOrchestrationDb: () => writer }
            } as unknown as RpcContext),
      callerTerminalHandle: 'creator',
      testPolicy: policy
        ? { kind: 'injected_test_policy', current: () => (allowed ? policyVersion : null) }
        : undefined,
      confirm,
      now: () => now,
      subscribeInvalidation: (cb) => {
        listeners.add(cb)
        return () => {
          listeners.delete(cb)
        }
      }
    })
    sessions.push(s)
    return s
  }
  const scope = { projectId: 'p-a', runId: run.id }
  const prepare = (s: IsolatedTaskReceiptSession, spec = 'private spec token') =>
    s.prepare({ ...scope, spec })
  const count = () => observer.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n
  const close = () => {
    for (const s of sessions) {
      s.dispose()
    }
    controller.dispose()
    observer.close()
    reader.close()
    if (db.db.isTransaction) {
      db.db.exec('ROLLBACK')
    }
    db.close()
    rmSync(root, { recursive: true, force: true })
  }
  return {
    db,
    file,
    observer,
    controller,
    ledger,
    run,
    context,
    contents,
    event,
    scope,
    confirm,
    session,
    prepare,
    count,
    close,
    assign,
    advance: (ms: number) => {
      now += ms
    },
    deny: () => {
      allowed = false
    },
    changePolicy: () => {
      policyVersion = 'injected-policy-v2'
    },
    invalidate: () => {
      catalogChanged()
      for (const cb of listeners) {
        cb()
      }
    }
  }
}
