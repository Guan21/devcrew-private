import { expect, it, vi } from 'vitest'
import { taskReceiptFixture } from './task-receipt-test-fixture'

it.each(['before rollback', 'after rollback'])(
  'retires receipt authority when transaction failure also loses %s',
  async (failure) => {
    const f = await taskReceiptFixture()
    const session = f.session()
    const prepared = await f.prepare(session)
    const args = { ...f.scope, operationId: prepared!.operationId }
    const invalidated = vi.fn()
    session.api().onInvalidated(invalidated)
    const exec = f.db.db.exec.bind(f.db.db)
    const spy = vi.spyOn(f.db.db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        throw new Error('injected pre-COMMIT failure')
      }
      if (sql === 'ROLLBACK') {
        if (failure === 'after rollback') {
          exec(sql)
        }
        throw new Error('injected rollback response failure')
      }
      exec(sql)
    })
    try {
      expect(session.commit(args)).toEqual({ status: 'error' })
      expect(invalidated).toHaveBeenCalledOnce()
      expect(session.read(args)).toEqual({ status: 'unavailable' })
      expect(session.commit(args)).toEqual({ status: 'unavailable' })
      expect(await f.prepare(session)).toBeNull()
      expect(f.count()).toBe(0)
      const unresolved = failure === 'before rollback'
      expect(f.db.db.isTransaction).toBe(unresolved)
      // An unresolved writer is evidence to preserve, not a successful cleanup.
      expect(f.db.db.prepare('SELECT COUNT(*) AS n FROM tasks').get()!.n).toBe(unresolved ? 1 : 0)
      expect(f.db.db.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(
        unresolved ? 1 : 0
      )
    } finally {
      spy.mockRestore()
      // Only this test-owned connection is recovered, after the unresolved outcome was asserted.
      if (f.db.db.isTransaction) {
        exec('ROLLBACK')
      }
      f.close()
    }
  }
)
