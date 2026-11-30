import { randomUUID } from 'node:crypto'
import type { LocalRunRecordsScope } from '../../shared/local-run-records'
import type {
  IsolatedTaskReceiptApi,
  IsolatedTaskReceiptResult
} from '../../shared/isolated-task-create-receipt'
import { ORCHESTRATION_MESSAGE_METHODS } from '../runtime/rpc/methods/orchestration/messaging/message-methods'
import {
  installIsolatedTaskReceiptSchema,
  insertTaskReceipt,
  TaskReceiptReader,
  type TaskReceiptLink
} from './task-receipt-storage'

import {
  taskReceiptDatabaseIdentity,
  taskReceiptScopeSnapshot,
  type TaskReceiptSessionDependencies as Dependencies,
  type TaskReceiptOperation as Operation
} from './task-receipt-operation-scope'

const unavailable = (): IsolatedTaskReceiptResult => ({ status: 'unavailable' })
const method = ORCHESTRATION_MESSAGE_METHODS.find((m) => m.name === 'orchestration.taskCreate')!
const owners = new Map<string, IsolatedTaskReceiptSession>()

// Unmounted, default-off implementation. Only explicitly injected test policy can enable it.
export class IsolatedTaskReceiptSession {
  private readonly sessionId = randomUUID()
  private readonly operations = new Map<string, Operation>()
  private readonly listeners = new Set<() => void>()
  private readonly cleanups: (() => void)[] = []
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly now: () => number
  private reader?: TaskReceiptReader
  private active = false
  private epoch = 0
  private scopeKey = ''
  private preparationGeneration = 0
  private disposed = false
  private revoking = false
  private ownershipKey = ''

  constructor(private readonly d: Dependencies) {
    this.now = d.now ?? Date.now
    if (d.enabled !== true || d.testPolicy?.kind !== 'injected_test_policy') {
      return
    }
    this.ownershipKey = taskReceiptDatabaseIdentity(d)
    installIsolatedTaskReceiptSchema(d.db.db)
    owners.get(this.ownershipKey)?.dispose()
    d.db.db.prepare('DELETE FROM task_create_receipts').run()
    this.reader = new TaskReceiptReader(d.databasePath)
    owners.set(this.ownershipKey, this)
    this.active = true
    const retire = () => this.dispose()
    const lifecycle: NodeJS.EventEmitter = d.contents
    for (const name of [
      'did-start-navigation',
      'did-finish-load',
      'render-process-gone',
      'destroyed',
      'did-fail-load'
    ]) {
      lifecycle.on(name, retire)
      this.cleanups.push(() => lifecycle.removeListener(name, retire))
    }
    this.cleanups.push(d.subscribeInvalidation(() => this.revoke()))
  }

  private snapshot(scope: LocalRunRecordsScope): string | null {
    return this.active ? taskReceiptScopeSnapshot(this.d, scope) : null
  }

  private valid(op: Operation): boolean {
    try {
      return op.epoch === this.epoch && op.snapshot === this.snapshot(op.scope)
    } catch {
      return false
    }
  }

  async prepare(
    args: LocalRunRecordsScope & { spec: string }
  ): Promise<{ operationId: string } | null> {
    try {
      const key = JSON.stringify([args.projectId, args.runId])
      if (this.scopeKey && this.scopeKey !== key) {
        this.revoke()
      }
      this.scopeKey = key
      if (this.operations.size) {
        return null
      }
      const generation = ++this.preparationGeneration
      const scope = { projectId: args.projectId, runId: args.runId }
      const snapshot = this.snapshot(scope),
        epoch = this.epoch,
        expires = this.now() + 60_000
      if (!snapshot) {
        return null
      }
      const params = method.params!.parse({
        spec: args.spec,
        run: args.runId,
        callerTerminalHandle: this.d.callerTerminalHandle
      })
      if (
        !(await this.d.confirm({
          ...scope,
          spec: args.spec,
          meaning: 'One logical Task creation receipt; no execution or Agent proof.'
        }))
      ) {
        return null
      }
      if (
        generation !== this.preparationGeneration ||
        epoch !== this.epoch ||
        this.now() >= expires ||
        snapshot !== this.snapshot(scope)
      ) {
        return null
      }
      const operationId = randomUUID()
      const timer = setTimeout(() => this.revoke(), Math.max(0, expires - this.now()))
      timer.unref?.()
      this.timers.add(timer)
      this.operations.set(operationId, {
        scope,
        snapshot,
        epoch,
        params,
        expires,
        state: 'prepared',
        timer
      })
      return { operationId }
    } catch {
      return null
    }
  }

  commit(args: LocalRunRecordsScope & { operationId: string }): IsolatedTaskReceiptResult {
    const op = this.operations.get(args.operationId)
    if (!op || op.scope.projectId !== args.projectId || op.scope.runId !== args.runId) {
      return unavailable()
    }
    if (op.state === 'committed') {
      return this.read(args)
    }
    if (op.state === 'failed') {
      return unavailable()
    }
    op.state = 'failed'
    if (op.timer) {
      clearTimeout(op.timer)
      this.timers.delete(op.timer)
    }
    const params = op.params
    op.params = null
    if (
      !this.valid(op) ||
      this.now() >= op.expires ||
      this.d.db.db.isTransaction ||
      this.d.context.runtime.getOrchestrationDb() !== this.d.db
    ) {
      return unavailable()
    }
    const db = this.d.db.db
    try {
      db.exec('BEGIN IMMEDIATE')
      if (!this.valid(op)) {
        throw new Error('Receipt scope changed')
      }
      const result = method.handler(params, this.d.context) as {
        task?: { id: string; run_id: string }
        then?: unknown
      }
      if (result?.then || !result?.task || result.task.run_id !== op.scope.runId) {
        throw new Error('Synchronous Task required')
      }
      const [policy, revision, incarnation] = JSON.parse(op.snapshot) as [string, number, string]
      const created = this.now()
      const link: TaskReceiptLink = {
        operation_id: args.operationId,
        task_id: result.task.id,
        project_id: op.scope.projectId,
        run_id: op.scope.runId,
        run_incarnation: incarnation,
        revision,
        run_identity: op.snapshot,
        policy_version: policy,
        session_id: this.sessionId,
        document_epoch: op.epoch,
        created_at: created,
        expires_at: created + 300_000
      }
      insertTaskReceipt(db, link)
      if (!this.valid(op)) {
        throw new Error('Receipt scope changed')
      }
      db.exec('COMMIT')
      op.state = 'committed'
      op.link = link
      const timer = setTimeout(() => this.revoke(), Math.max(0, link.expires_at - this.now()))
      timer.unref?.()
      this.timers.add(timer)
    } catch {
      try {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
      } catch {
        this.active = false
      } finally {
        this.revoke()
      }
      return { status: 'error' }
    }
    return this.read(args)
  }

  read(args: LocalRunRecordsScope & { operationId: string }): IsolatedTaskReceiptResult {
    const op = this.operations.get(args.operationId)
    if (
      !op ||
      op.state !== 'committed' ||
      !op.link ||
      op.scope.projectId !== args.projectId ||
      op.scope.runId !== args.runId
    ) {
      return unavailable()
    }
    if (!this.valid(op) || this.now() >= op.link.expires_at) {
      this.revoke()
      return unavailable()
    }
    try {
      const receipt = this.reader?.read(op.link)
      if (!receipt || !this.valid(op) || this.now() >= op.link.expires_at) {
        return unavailable()
      }
      return { status: 'ready', authorization: 'injected_test_policy', receipt }
    } catch {
      return { status: 'error' }
    }
  }

  revoke(): void {
    if (this.revoking) {
      return
    }
    this.revoking = true
    this.epoch++
    this.preparationGeneration++
    this.operations.clear()
    for (const timer of this.timers) {
      clearTimeout(timer)
    }
    this.timers.clear()
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        /* Consumer failure must not interrupt retirement. */
      }
    }
    if (this.reader) {
      try {
        // Preserve an unresolved transaction; retirement must not add writes to it.
        if (!this.d.db.db.isTransaction) {
          this.d.db.db
            .prepare('DELETE FROM task_create_receipts WHERE session_id=?')
            .run(this.sessionId)
        }
      } catch {
        this.active = false
      }
    }
    this.revoking = false
  }

  api(): IsolatedTaskReceiptApi {
    return {
      authorization: 'injected_test_policy',
      prepare: (args) => this.prepare(args),
      commit: async (args) => this.commit(args),
      read: async (args) => this.read(args),
      revoke: async () => this.revoke(),
      onInvalidated: (listener) => {
        this.listeners.add(listener)
        return () => {
          this.listeners.delete(listener)
        }
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.active = false
    this.revoke()
    for (const close of this.cleanups.splice(0)) {
      close()
    }
    this.reader?.close()
    this.reader = undefined
    this.listeners.clear()
    if (owners.get(this.ownershipKey) === this) {
      owners.delete(this.ownershipKey)
    }
  }
}
