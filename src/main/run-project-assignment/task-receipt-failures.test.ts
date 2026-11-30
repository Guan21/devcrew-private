import { afterEach, expect, it, vi } from 'vitest'
import { taskReceiptFixture } from './task-receipt-test-fixture'
import { TaskReceiptReader } from './task-receipt-storage'
import { OrchestrationDb } from '../runtime/orchestration/db'

const cleanup: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0)) {
    close()
  }
})

it('retires and notifies the previous isolated owner before a replacement clears linkages', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  const invalidated = vi.fn()
  s.api().onInvalidated(invalidated)
  const replacement = f.session()
  expect(invalidated).toHaveBeenCalledOnce()
  expect(s.read(args).status).toBe('unavailable')
  expect(replacement.read(args).status).toBe('unavailable')
  expect(f.count()).toBe(1)
})

it('retires a receipt when runtime database identity changes', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  vi.spyOn(f.context.runtime, 'getOrchestrationDb').mockReturnValue({} as never)
  expect(s.read(args).status).toBe('unavailable')
})

it('expires abandoned preparation and notifies without retaining its Task input indefinitely', async () => {
  vi.useFakeTimers()
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const invalidated = vi.fn()
  s.api().onInvalidated(invalidated)
  f.advance(60_000)
  vi.advanceTimersByTime(60_000)
  expect(invalidated).toHaveBeenCalledOnce()
  expect(s.commit({ ...f.scope, operationId: p!.operationId }).status).toBe('unavailable')
  expect(f.count()).toBe(0)
})
async function fixture() {
  const f = await taskReceiptFixture()
  cleanup.push(f.close)
  return f
}

it('retires the owner across distinct writer handles to the same database file', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  s.commit({ ...f.scope, operationId: p!.operationId })
  const invalidated = vi.fn()
  s.api().onInvalidated(invalidated)
  const second = new OrchestrationDb(f.file)
  try {
    f.session(true, true, second)
    expect(invalidated).toHaveBeenCalledOnce()
    expect(f.count()).toBe(1)
  } finally {
    second.close()
  }
})

it('exposes neither row on independent connection before COMMIT, then both after COMMIT', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const exec = f.db.db.exec.bind(f.db.db)
  let checked = false
  vi.spyOn(f.db.db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') {
      checked = true
      expect(f.count()).toBe(0)
      expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
    }
    exec(sql)
  })
  expect(s.commit({ ...f.scope, operationId: p!.operationId }).status).toBe('ready')
  expect(checked).toBe(true)
  expect(f.count()).toBe(1)
})

it('rolls back on injected pre-COMMIT failure and will not replay after failure is removed', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const exec = f.db.db.exec.bind(f.db.db)
  const spy = vi.spyOn(f.db.db, 'exec').mockImplementation((sql) => {
    if (sql === 'COMMIT') {
      throw new Error('injected commit failure before SQLite COMMIT')
    }
    exec(sql)
  })
  const args = { ...f.scope, operationId: p!.operationId }
  expect(s.commit(args).status).toBe('error')
  spy.mockRestore()
  expect(s.commit(args).status).toBe('unavailable')
  expect(f.count()).toBe(0)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
})

it('keeps a committed Task on read failure and duplicate commit only re-reads', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  vi.spyOn(TaskReceiptReader.prototype, 'read').mockImplementationOnce(() => {
    throw new Error('injected reader fault')
  })
  const args = { ...f.scope, operationId: p!.operationId }
  expect(s.commit(args).status).toBe('error')
  expect(f.count()).toBe(1)
  const writer = vi.spyOn(f.db, 'createTask')
  expect(s.commit(args).status).toBe('ready')
  expect(writer).not.toHaveBeenCalled()
  expect(f.count()).toBe(1)
})

it('retires ambiguous post-COMMIT response without replaying the persisted Task', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  const exec = f.db.db.exec.bind(f.db.db)
  const spy = vi.spyOn(f.db.db, 'exec').mockImplementation((sql) => {
    exec(sql)
    if (sql === 'COMMIT') {
      throw new Error('injected response loss after actual SQLite COMMIT')
    }
  })
  expect(s.commit(args).status).toBe('error')
  spy.mockRestore()
  expect(s.commit(args).status).toBe('unavailable')
  expect(f.count()).toBe(1)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
})

it('revalidates after the independent read and clears revoked receipt linkage only', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  const read = TaskReceiptReader.prototype.read
  vi.spyOn(TaskReceiptReader.prototype, 'read').mockImplementationOnce(
    function (this: TaskReceiptReader, link) {
      const receipt = read.call(this, link)
      s.revoke()
      return receipt
    }
  )
  expect(s.read(args).status).toBe('unavailable')
  expect(f.count()).toBe(1)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
})

it('preserves original params and rejects expired confirmation without writing', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s, 'original private specification')
  s.commit({ ...f.scope, operationId: p!.operationId, spec: 'replacement' } as never)
  expect(f.db.db.prepare('SELECT spec FROM tasks').get()!.spec).toBe(
    'original private specification'
  )
  f.confirm.mockImplementationOnce(async () => {
    f.advance(60_000)
    return true
  })
  expect(await f.prepare(s)).toBeNull()
  expect(f.count()).toBe(1)
})

it('refuses unsupported schema, keeps core version, and no previous session grant is restored', async () => {
  const f = await fixture(),
    version = f.db.db.pragma('user_version', { simple: true })
  const s = f.session(),
    p = await f.prepare(s),
    args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  f.db.db.prepare('UPDATE task_create_receipt_schema SET version=2 WHERE id=1').run()
  expect(s.read(args).status).toBe('unavailable')
  expect(() => f.session()).toThrow('Unsupported receipt schema')
  expect(f.db.db.pragma('user_version', { simple: true })).toBe(version)
  expect(f.count()).toBe(1)
})

it('never treats altered stored linkage or receipt for another Task as authority', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s),
    args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  const sibling = f.db.createTask({ runId: f.run.id, spec: 'historical sibling' })
  f.db.db
    .prepare('UPDATE task_create_receipts SET task_id=? WHERE operation_id=?')
    .run(sibling.id, p!.operationId)
  expect(s.read(args).status).toBe('unavailable')
  expect(f.count()).toBe(2)
})
