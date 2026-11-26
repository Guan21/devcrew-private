import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import { RunAssignmentController } from './controller'

describe('Main assignment service with real SQLite', () => {
  const opened: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of opened.splice(0)) {
      db.close()
    }
  })

  function fixture() {
    const db = new OrchestrationDb(':memory:')
    opened.push(db)
    installRunProjectAssignmentSchema(db.db)
    const run = db.createRun({
      objective: 'not sent to renderer',
      coordinatorHandle: 'h',
      coordinatorPaneKey: 'pane'
    })
    const ledger = new RunProjectAssignmentLedger(db.db)
    const confirm = vi.fn(async () => true)
    const create = () => {
      const frame = { url: 'file:///candidate/index.html' }
      const contents = Object.assign(new EventEmitter(), {
        mainFrame: frame,
        session: {},
        getURL: () => frame.url,
        isDestroyed: () => false
      })
      const controller = new RunAssignmentController({
        window: { webContents: contents, isDestroyed: () => false } as never,
        exactURL: frame.url,
        enabled: () => true,
        profile: 'isolated-development',
        ledger,
        listRunIds: () => [run.id],
        inspectRun: (id) => (id === run.id ? 'identity' : null),
        projects: () => [{ id: 'p', label: 'Project' }],
        subscribeCatalog: () => () => {},
        confirm
      })
      contents.emit('did-finish-load')
      const event = { sender: contents, senderFrame: frame } as never
      return { controller, event }
    }
    return { db, run, ledger, confirm, create }
  }

  it('preserves organizational declaration while requiring reconfirmation after controller restart', async () => {
    const f = fixture()
    let owner = f.create()
    let s = owner.controller.select(owner.event, { runId: f.run.id, projectId: 'p' })
    expect(s.view.status).toBe('unassigned')
    expect(
      (await owner.controller.mutate(owner.event, { selectionId: s.selectionId, action: 'assign' }))
        .view.status
    ).toBe('user_declared')
    expect(f.confirm).not.toHaveBeenCalled()
    owner = f.create()
    s = owner.controller.select(owner.event, { runId: f.run.id, projectId: 'p' })
    expect(s.view.status).toBe('needs_reconfirmation')
    expect(
      (await owner.controller.mutate(owner.event, { selectionId: s.selectionId, action: 'assign' }))
        .view.status
    ).toBe('user_declared')
    expect(f.confirm).toHaveBeenCalledOnce()
    expect(f.ledger.state(f.run.id)?.revision).toBe(2)
    expect(owner.controller.options(owner.event).runs).toEqual([{ id: f.run.id }])
  })

  it('clears only selected Run audit after native consent without resetting compact history', async () => {
    const f = fixture()
    const owner = f.create()
    let s = owner.controller.select(owner.event, { runId: f.run.id, projectId: 'p' })
    await owner.controller.mutate(owner.event, { selectionId: s.selectionId, action: 'assign' })
    s = owner.controller.select(owner.event, { runId: f.run.id, projectId: null })
    await owner.controller.mutate(owner.event, {
      selectionId: s.selectionId,
      action: 'clear_history'
    })
    expect(f.confirm).toHaveBeenCalledOnce()
    expect(f.ledger.state(f.run.id)).toMatchObject({
      revision: 1,
      everAssociated: true,
      currentProjectId: 'p'
    })
    expect(f.ledger.history({ runId: f.run.id, limit: 10 })).toEqual([])
  })

  it('rejects revision replacement during native confirmation', async () => {
    const f = fixture()
    const owner = f.create()
    let s = owner.controller.select(owner.event, { runId: f.run.id, projectId: 'p' })
    await owner.controller.mutate(owner.event, { selectionId: s.selectionId, action: 'assign' })
    s = owner.controller.select(owner.event, { runId: f.run.id, projectId: null })
    f.confirm.mockImplementationOnce(async () => {
      f.ledger.purgeProject('p')
      return true
    })
    await expect(
      owner.controller.mutate(owner.event, { selectionId: s.selectionId, action: 'revoke' })
    ).rejects.toThrow()
    expect(f.ledger.state(f.run.id)).toMatchObject({ revision: 2, currentProjectId: null })
  })
})
