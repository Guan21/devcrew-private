import { afterEach, expect, it, vi } from 'vitest'
import { taskReceiptFixture } from './task-receipt-test-fixture'

const cleanup: (() => void)[] = []
afterEach(() => {
  for (const close of cleanup.splice(0)) {
    close()
  }
})
async function fixture() {
  const f = await taskReceiptFixture()
  cleanup.push(f.close)
  return f
}

it('keeps default-off and missing-policy paths uninstalled while ordinary Tasks still work', async () => {
  const f = await fixture()
  for (const s of [f.session(false), f.session(true, false)]) {
    expect(await f.prepare(s)).toBeNull()
    expect(s.read({ ...f.scope, operationId: 'unknown' })).toEqual({ status: 'unavailable' })
  }
  expect(
    f.db.db.prepare("SELECT name FROM sqlite_master WHERE name='task_create_receipts'").get()
  ).toBeUndefined()
  expect(
    f.context.runtime.getOrchestrationDb().createTask({ runId: f.run.id, spec: 'ordinary' }).id
  ).toBeTruthy()
})

it('commits actual handler Task plus exact receipt atomically, with explicit test authority', async () => {
  const f = await fixture(),
    s = f.session(),
    prepared = await f.prepare(s)
  expect(prepared).not.toBeNull()
  const writer = vi.spyOn(f.db, 'createTask')
  const insert = f.db.db
    .prepare(`CREATE TEMP TRIGGER observe_receipt BEFORE INSERT ON task_create_receipts
    BEGIN SELECT CASE WHEN NOT EXISTS (SELECT 1 FROM tasks WHERE id=NEW.task_id)
    THEN RAISE(ABORT, 'missing task') END; END`)
  insert.run()
  const result = s.commit({ ...f.scope, operationId: prepared!.operationId })
  expect(result).toMatchObject({
    status: 'ready',
    authorization: 'injected_test_policy',
    receipt: {
      ...f.scope,
      provenance: 'main_logical_task_create',
      committed: true,
      version: 1
    }
  })
  expect(writer).toHaveBeenCalledOnce()
  expect(f.count()).toBe(1)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(1)
  expect(JSON.stringify(result)).not.toMatch(/private|spec|creator|status.*completed|EXECUTED_BY/)
  expect(s.commit({ ...f.scope, operationId: prepared!.operationId })).toEqual(result)
  expect(writer).toHaveBeenCalledOnce()
})

it('rolls back Task on linkage failure and never retries the failed operation', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  f.db.db.exec(
    "CREATE TEMP TRIGGER fail_receipt BEFORE INSERT ON task_create_receipts BEGIN SELECT RAISE(ABORT,'test linkage failure'); END"
  )
  expect(s.commit({ ...f.scope, operationId: p!.operationId })).toEqual({ status: 'error' })
  expect(f.count()).toBe(0)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
  f.db.db.exec('DROP TRIGGER fail_receipt')
  expect(s.commit({ ...f.scope, operationId: p!.operationId }).status).toBe('unavailable')
  expect(f.count()).toBe(0)
})

it.each(['BEGIN IMMEDIATE', 'BEGIN IMMEDIATE; SAVEPOINT caller'])(
  'rejects nested %s before writes',
  async (sql) => {
    const f = await fixture(),
      s = f.session(),
      p = await f.prepare(s)
    f.db.db.exec(sql)
    expect(s.commit({ ...f.scope, operationId: p!.operationId }).status).toBe('unavailable')
    f.db.db.exec('ROLLBACK')
    expect(f.count()).toBe(0)
  }
)

it('rejects cross-Project selectors and policy changes without reading sibling Tasks', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  f.db.createTask({ runId: f.run.id, spec: 'historical never adopted' })
  expect(s.read({ ...args, projectId: 'p-b' }).status).toBe('unavailable')
  expect(s.read({ ...args, operationId: 'sibling' }).status).toBe('unavailable')
  f.changePolicy()
  expect(s.read(args).status).toBe('unavailable')
  expect(f.count()).toBe(2)
})

it.each(['revoke', 'switch', 'catalog', 'reload', 'session', 'incarnation', 'revision', 'policy'])(
  'retires exact receipt reads on %s',
  async (reason) => {
    const f = await fixture(),
      s = f.session(),
      p = await f.prepare(s)
    const args = { ...f.scope, operationId: p!.operationId }
    expect(s.commit(args).status).toBe('ready')
    if (reason === 'revoke') {
      s.revoke()
    }
    if (reason === 'switch') {
      await f.assign('p-b')
      await f.assign('p-a')
    }
    if (reason === 'catalog') {
      f.invalidate()
    }
    if (reason === 'reload') {
      f.contents.emit('did-start-navigation')
      f.contents.emit('did-finish-load')
    }
    if (reason === 'session') {
      f.contents.session = {}
    }
    if (reason === 'incarnation') {
      f.db.db
        .prepare('UPDATE run_project_assignment_state SET run_incarnation=? WHERE run_id=?')
        .run('replaced', f.run.id)
    }
    if (reason === 'revision') {
      await f.assign()
    }
    if (reason === 'policy') {
      f.deny()
    }
    expect(s.read(args).status).toBe('unavailable')
    expect(f.count()).toBe(1)
  }
)

it('does not revive old operations on restart or extend expiry on duplicate commit', async () => {
  const f = await fixture(),
    s = f.session(),
    p = await f.prepare(s)
  const args = { ...f.scope, operationId: p!.operationId }
  s.commit(args)
  f.advance(299_999)
  expect(s.commit(args).status).toBe('ready')
  f.advance(1)
  expect(s.read(args).status).toBe('unavailable')
  const next = f.session()
  expect(next.read(args).status).toBe('unavailable')
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
  expect(f.count()).toBe(1)
})

it('rejects late confirmation and changed spec cannot be passed to commit', async () => {
  const f = await fixture(),
    s = f.session()
  let finish!: (value: boolean) => void
  f.confirm.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  const pending = f.prepare(s)
  f.invalidate()
  finish(true)
  expect(await pending).toBeNull()
  expect(f.count()).toBe(0)
})
