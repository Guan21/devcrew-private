import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import type { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { RunAssignmentController } from './controller'

function fixture() {
  let destroyed = false
  let enabled = true
  let now = Date.now()
  let runIdentity = 'local-identity'
  const frame = { url: 'file:///candidate/index.html' }
  const session = {}
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    session,
    getURL: () => frame.url,
    isDestroyed: () => false
  })
  const window = {
    get webContents() {
      if (destroyed) {
        throw new Error('Object has been destroyed')
      }
      return contents
    },
    isDestroyed: () => destroyed
  }
  let invalidate = () => {}
  let revision = 0
  let current: string | null = null
  let associated = false
  const ledger = {
    state: () => ({
      runId: 'run',
      revision,
      currentProjectId: current,
      everAssociated: associated,
      historyKnown: true,
      runIncarnation: 'incarnation'
    }),
    append: vi.fn<RunProjectAssignmentLedger['append']>((command) => {
      revision++
      current = command.action === 'assign' ? command.projectId : null
      associated = true
      return {
        sequence: revision,
        requestId: command.requestId,
        runId: command.runId,
        projectId: command.projectId,
        action: command.action,
        provenance: 'user_declared',
        applicationSessionId: command.applicationSessionId,
        revision,
        supersedesRevision: command.expectedRevision,
        schemaVersion: 1,
        createdAt: command.issuedAt
      }
    }),
    clearHistory: vi.fn<RunProjectAssignmentLedger['clearHistory']>(() => ({
      deletedAuditRecords: 0
    }))
  }
  const confirm = vi.fn(async () => true)
  const readRecords = vi.fn(() => ({
    status: 'ready',
    projectId: 'project',
    runId: 'run',
    tasks: []
  }))
  const controller = new RunAssignmentController({
    window: window as never,
    exactURL: frame.url,
    enabled: () => enabled,
    now: () => now,
    profile: 'isolated-development',
    ledger,
    listRunIds: () => ['run'],
    inspectRun: () => runIdentity,
    projects: () => [{ id: 'project', label: 'Project' }],
    subscribeCatalog: (listener) => {
      invalidate = listener
      return () => {}
    },
    confirm,
    readRecords: readRecords as never
  })
  const event = { sender: contents, senderFrame: frame } as unknown as IpcMainInvokeEvent
  contents.emit('did-finish-load')
  return {
    controller,
    event,
    contents,
    frame,
    session,
    ledger,
    confirm,
    readRecords,
    destroy: () => {
      destroyed = true
      contents.emit('destroyed')
    },
    invalidate: () => invalidate(),
    disable: () => {
      enabled = false
    },
    expire: () => {
      now += 60_000
    },
    replaceRun: () => {
      runIdentity = 'replacement'
    }
  }
}

describe('Run Assignment Main document authority', () => {
  it('reads only a current confirmed declaration and retires the read on revoke or replacement', async () => {
    const f = fixture(),
      request = { projectId: 'project', runId: 'run' }
    expect(f.controller.records(f.event, request).status).toBe('unavailable')
    let token = f.controller.select(f.event, request)
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    expect(f.controller.records(f.event, request).status).toBe('ready')
    expect(f.readRecords).toHaveBeenCalledExactlyOnceWith({
      ...request,
      revision: 1,
      runIncarnation: 'incarnation'
    })
    expect(f.controller.records(f.event, { ...request, projectId: 'other' }).status).toBe(
      'unavailable'
    )
    token = f.controller.select(f.event, { runId: 'run', projectId: null })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'revoke' })
    expect(f.controller.records(f.event, request).status).toBe('revoked')
    expect(f.readRecords).toHaveBeenCalledOnce()
  })
  it('requires current identity again after replacement and never exposes raw reader errors', async () => {
    const f = fixture(),
      request = { projectId: 'project', runId: 'run' }
    const token = f.controller.select(f.event, request)
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    f.readRecords.mockImplementationOnce(() => {
      throw new Error('secret database path')
    })
    expect(f.controller.records(f.event, request)).toEqual({ ...request, status: 'error' })
    f.replaceRun()
    expect(f.controller.records(f.event, request)).toEqual({
      ...request,
      status: 'unavailable',
      reason: 'reconfirmation_required'
    })
  })
  it('denies records to old documents and arbitrary frame senders before any database read', () => {
    const f = fixture(),
      request = { projectId: 'project', runId: 'run' }
    expect(() => f.controller.records({ ...f.event, senderFrame: {} } as never, request)).toThrow(
      'Assignment unavailable'
    )
    f.contents.emit('did-start-navigation')
    expect(() => f.controller.records(f.event, request)).toThrow('Assignment unavailable')
    expect(f.readRecords).not.toHaveBeenCalled()
  })
  it('requires fresh confirmation after the native coordinator identity changes', async () => {
    const f = fixture()
    const token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    f.replaceRun()
    const selected = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    expect(selected.view.status).toBe('needs_reconfirmation')
    expect(selected.view.trustedExecution).toBe('unavailable')
  })
  it('disposes through a stable WebContents after its BrowserWindow getter becomes unusable', () => {
    const f = fixture()
    expect(() => f.destroy()).not.toThrow()
    expect(f.contents.eventNames()).toEqual([])
    expect(() => f.controller.select(f.event, { runId: 'run', projectId: 'project' })).toThrow(
      'Assignment unavailable'
    )
    expect(() => f.controller.dispose()).not.toThrow()
  })
  it('retires in-flight native confirmation when its Main window attachment is disposed', async () => {
    const f = fixture()
    let s = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: s.selectionId, action: 'assign' })
    s = f.controller.select(f.event, { runId: 'run', projectId: null })
    f.confirm.mockImplementationOnce(async () => {
      f.controller.dispose()
      return true
    })
    await expect(
      f.controller.mutate(f.event, { selectionId: s.selectionId, action: 'revoke' })
    ).rejects.toThrow('Assignment unavailable')
    expect(f.ledger.append).toHaveBeenCalledOnce()
  })

  it.each(['mode', 'expiry', 'coordinator'] as const)(
    'rechecks %s after native confirmation',
    async (kind) => {
      const f = fixture()
      let s = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
      await f.controller.mutate(f.event, { selectionId: s.selectionId, action: 'assign' })
      s = f.controller.select(f.event, { runId: 'run', projectId: null })
      f.confirm.mockImplementationOnce(async () => {
        if (kind === 'mode') {
          f.disable()
        }
        if (kind === 'expiry') {
          f.expire()
        }
        if (kind === 'coordinator') {
          f.replaceRun()
        }
        return true
      })
      await expect(
        f.controller.mutate(f.event, { selectionId: s.selectionId, action: 'revoke' })
      ).rejects.toThrow()
      expect(f.ledger.append).toHaveBeenCalledOnce()
    }
  )
  it('commits a selected local Run once and returns only organizational state', async () => {
    const f = fixture()
    const token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    const result = await f.controller.mutate(f.event, {
      selectionId: token.selectionId,
      action: 'assign'
    })
    expect(result.view).toMatchObject({
      projectId: 'project',
      status: 'user_declared',
      trustedExecution: 'unavailable'
    })
    expect(f.ledger.append).toHaveBeenCalledOnce()
    await expect(
      f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    ).rejects.toThrow()
  })

  it('rejects other frames, malformed arguments and restored catalog ABA', () => {
    const f = fixture()
    expect(() =>
      f.controller.select({ ...f.event, senderFrame: { url: f.frame.url } } as never, {
        runId: 'run',
        projectId: 'project'
      })
    ).toThrow()
    expect(() =>
      f.controller.select(f.event, { runId: 'run', projectId: 'project', surprise: true })
    ).toThrow()
    const token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    f.invalidate()
    return expect(
      f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    ).rejects.toThrow()
  })

  it('invalidates on navigation even when exact document URL returns', async () => {
    const f = fixture()
    const token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    f.contents.emit('did-start-navigation')
    f.contents.emit('did-finish-load')
    await expect(
      f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    ).rejects.toThrow()
  })

  it('rechecks catalog and document after native confirmation', async () => {
    const f = fixture()
    let token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    token = f.controller.select(f.event, { runId: 'run', projectId: null })
    f.confirm.mockImplementationOnce(async () => {
      f.invalidate()
      return true
    })
    await expect(
      f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'revoke' })
    ).rejects.toThrow()
    expect(f.ledger.append).toHaveBeenCalledOnce()
  })

  it('allows revocation selecting the current Project while rejecting an unrelated target', async () => {
    const f = fixture()
    let token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    expect(
      (await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'revoke' }))
        .view.status
    ).toBe('revoked')
  })

  it('rejects superseded selections made while a native dialog awaits', async () => {
    const f = fixture()
    let token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    token = f.controller.select(f.event, { runId: 'run', projectId: null })
    f.confirm.mockImplementationOnce(async () => {
      f.controller.select(f.event, { runId: 'run', projectId: 'project' })
      return true
    })
    await expect(
      f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'revoke' })
    ).rejects.toThrow()
    expect(f.ledger.append).toHaveBeenCalledOnce()
  })

  it.each(['session', 'frame', 'process'] as const)(
    'rechecks %s after the native dialog',
    async (kind) => {
      const f = fixture()
      let token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
      await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
      token = f.controller.select(f.event, { runId: 'run', projectId: null })
      f.confirm.mockImplementationOnce(async () => {
        if (kind === 'session') {
          f.contents.session = {}
        }
        if (kind === 'frame') {
          f.contents.mainFrame = { url: f.frame.url }
        }
        if (kind === 'process') {
          f.contents.emit('render-process-gone')
        }
        return true
      })
      await expect(
        f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'revoke' })
      ).rejects.toThrow()
      expect(f.ledger.append).toHaveBeenCalledOnce()
    }
  )

  it('clears the current-process reconfirmation marker on catalog invalidation', async () => {
    const f = fixture()
    const token = f.controller.select(f.event, { runId: 'run', projectId: 'project' })
    await f.controller.mutate(f.event, { selectionId: token.selectionId, action: 'assign' })
    f.invalidate()
    expect(f.controller.select(f.event, { runId: 'run', projectId: 'project' }).view.status).toBe(
      'needs_reconfirmation'
    )
  })
})
