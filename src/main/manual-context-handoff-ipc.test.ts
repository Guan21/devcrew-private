import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, IpcRenderer } from 'electron'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  OFFLINE_CONTEXT_RETIRE_CHANNEL
} from '../shared/shared-project-context/manual-handoff-ipc'
import { createOfflineContextHandoffApi } from '../preload/manual-context-handoff-api'
import { registerOfflineContextHandoffIpc } from './manual-context-handoff-ipc'

vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: (contents: { owner: unknown }) => contents.owner }
}))

const now = () => Date.parse('2026-11-20T08:00:00.000Z')
const selection = {
  projectId: 'project-a',
  taskId: 'task-a',
  kind: 'handoff' as const,
  targetProvider: 'codex' as const,
  selectionGeneration: 1
}
const candidate = {
  ...selection,
  contextId: 'handoff-a',
  revision: 1,
  generatedAt: '2026-11-20T07:00:00.000Z',
  expiresAt: '2026-11-21T07:00:00.000Z',
  source: { provider: 'claude-code', runId: 'run-a' },
  content: {
    goal: 'Review changed login behavior',
    completedClaims: [],
    decisions: [],
    relevantFiles: [],
    evidenceRefs: [],
    risks: [],
    remainingWork: [],
    nextAction: 'Review the diff'
  }
}

it('transfers a handoff through an approved document and prevents after-close replies', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'offline-handoff-ipc-'))
  try {
    const path = join(directory, 'handoff.json')
    const url = 'file:///devcrew/index.html'
    const contents = Object.assign(new EventEmitter(), {
      id: 1,
      session: {},
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      send: vi.fn(),
      mainFrame: { url, processId: 1, routingId: 1, isDestroyed: () => false }
    })
    const window = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
      webContents: contents
    }) as unknown as BrowserWindow
    Object.assign(contents, { owner: window })
    const ipc = {
      handle: vi.fn<IpcMain['handle']>(),
      removeHandler: vi.fn<IpcMain['removeHandler']>()
    }
    let retireOnOpen = false
    let generation = 1
    let invalidate: (() => void) | undefined
    const removeInvalidation = vi.fn()
    const snapshot = {
      projectId: selection.projectId,
      tasks: [],
      summary: {
        total: 0,
        unknown: 0,
        started: 0,
        completed: 0,
        withRequestedReviews: 0,
        withFailedTests: 0,
        withFailedRuns: 0
      }
    }
    const options = {
      window,
      dialog: {
        showSaveDialog: async () => ({ canceled: false, filePath: path }),
        showOpenDialog: async () => {
          if (retireOnOpen) {
            invalidate?.()
          }
          return { canceled: false, filePaths: [path] }
        }
      },
      readNow: now
    }
    expect(registerOfflineContextHandoffIpc(ipc, options)).toBeUndefined()
    expect(ipc.handle).not.toHaveBeenCalled()
    const dispose = registerOfflineContextHandoffIpc(ipc, {
      ...options,
      approval: {
        expectedDocumentUrl: url,
        currentAppProfile: () => 'personal',
        readExportSelection: () => ({ selection, candidate, impactSession: undefined }),
        readImportSelection: () => ({ expected: candidate, generation }),
        readMap: () => snapshot,
        subscribeInvalidation: (retire) => {
          invalidate = retire
          return removeInvalidation
        }
      }
    })

    const [channel, handle] = ipc.handle.mock.calls[0]!
    expect(channel).toBe(OFFLINE_CONTEXT_HANDOFF_CHANNEL)
    const event = {
      sender: contents,
      senderFrame: contents.mainFrame
    } as unknown as IpcMainInvokeEvent
    const on = vi.fn<IpcRenderer['on']>()
    const removeListener = vi.fn<IpcRenderer['removeListener']>()
    const api = createOfflineContextHandoffApi({
      on,
      removeListener,
      invoke: async (name, action, payload) => {
        expect(name).toBe(channel)
        return handle(event, action, payload)
      }
    })
    const listener = vi.fn()
    const unsubscribe = api.onRetired(listener)
    expect(on).toHaveBeenCalledExactlyOnceWith(OFFLINE_CONTEXT_RETIRE_CHANNEL, expect.any(Function))
    unsubscribe()
    expect(removeListener).toHaveBeenCalledExactlyOnceWith(...on.mock.calls[0]!)
    await expect(api.loadMap('other-project')).resolves.toBeNull()
    await expect(api.loadMap(selection.projectId)).resolves.toEqual(snapshot)
    await expect(
      handle({ ...event, senderFrame: null }, 'loadMap', selection.projectId)
    ).resolves.toBeNull()
    await expect(handle({ ...event, senderFrame: null }, 'open', 'a'.repeat(64))).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    await expect(api.recipient({ ...selection, taskId: 'unapproved-task' })).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    const resolved = await api.recipient(selection)
    if (!resolved.ok) {
      throw new Error(resolved.reason)
    }
    await expect(api.open({ sha256: 'invalid' }, resolved.recipient)).resolves.toEqual({
      ok: false,
      reason: 'invalid_input'
    })
    const preview = buildManualContextExportPreview(selection, candidate, now())
    if (!preview.ok) {
      throw new Error(preview.reason)
    }
    await expect(api.preview({ ...selection, taskId: 'unapproved-task' })).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    await expect(api.preview(selection)).resolves.toEqual(preview)
    const pending = api.save(preview)
    await expect(api.save(preview)).resolves.toEqual({ ok: false, reason: 'busy' })
    const saved = await pending
    if (!saved.ok) {
      throw new Error(saved.reason)
    }
    expect(await readFile(path, 'utf8')).toBe(preview.json)
    await expect(api.open(saved.pin, resolved.recipient)).resolves.toEqual({
      ok: true,
      value: preview.document
    })
    generation = 2
    await expect(api.open(saved.pin, resolved.recipient)).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    const renewed = await api.recipient(selection)
    if (!renewed.ok) {
      throw new Error(renewed.reason)
    }
    retireOnOpen = true
    await expect(api.open(saved.pin, renewed.recipient)).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    window.emit('closed')
    dispose?.()
    expect(ipc.removeHandler).toHaveBeenCalledExactlyOnceWith(channel)
    expect(contents.send).toHaveBeenCalledExactlyOnceWith(OFFLINE_CONTEXT_RETIRE_CHANNEL)
    expect(removeInvalidation).toHaveBeenCalledOnce()
    await expect(api.loadMap(selection.projectId)).resolves.toBeNull()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
