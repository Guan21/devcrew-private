import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, IpcRenderer } from 'electron'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { buildManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  OFFLINE_CONTEXT_RETIRE_CHANNEL
} from '../shared/shared-project-context/manual-handoff-ipc'
import { createOfflineContextHandoffApi } from '../preload/manual-context-handoff-api'
import { activityGraphNodeId } from '../shared/activity-graph/activity-graph-identities'
import { ACTIVITY_GRAPH_VERSION, type ActivityGraph } from '../shared/activity-graph/activity-graph'
import { registerOfflineContextHandoffIpc } from './manual-context-handoff-ipc'
import { createOfflineProjectContextApproval } from './offline-project-context-approval'
import { loadApprovedOfflineProjectEvents } from './offline-project-event-approval'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'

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
  source: { provider: 'claude-code' as const, runId: 'run-a' },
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

const otherProjectId = 'project-b'
const taskNode = (projectId: string): ActivityGraph['nodes'][number] => ({
  id: activityGraphNodeId(projectId, 'task', selection.taskId),
  type: 'task',
  projectId,
  createdAt: candidate.generatedAt,
  updatedAt: candidate.generatedAt,
  sourceEventId: 'observed-start',
  evidenceRefs: [],
  metadata: { taskId: selection.taskId, status: 'started' }
})

const approvedInput = () => ({
  graph: {
    version: ACTIVITY_GRAPH_VERSION,
    nodes: [taskNode(selection.projectId), taskNode(otherProjectId)],
    edges: []
  },
  projectId: selection.projectId,
  handoff: { selection, candidate, impactSession: undefined },
  recipient: { expected: candidate, generation: 1 },
  readNow: now
})

it('does not register Context actions without a revocation subscription', () => {
  const window = Object.assign(new EventEmitter(), {
    webContents: Object.assign(new EventEmitter(), { session: {} })
  }) as unknown as BrowserWindow
  const ipc = {
    handle: vi.fn<IpcMain['handle']>(),
    removeHandler: vi.fn<IpcMain['removeHandler']>()
  }

  expect(
    registerOfflineContextHandoffIpc(ipc, {
      window,
      dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
      approval: {
        expectedDocumentUrl: 'file:///approved/index.html',
        currentAppProfile: () => 'personal',
        readExportSelection: () => null,
        readImportSelection: () => null
      }
    })
  ).toBeUndefined()
  expect(ipc.handle).not.toHaveBeenCalled()
})

it('rejects foreign handoff authority and revokes a previously issued project snapshot', () => {
  const input = approvedInput()
  expect(() =>
    createOfflineProjectContextApproval({ ...input, projectId: otherProjectId })
  ).toThrow('The approved handoff must match an observed project task')
  expect(() =>
    createOfflineProjectContextApproval({ ...input, handoff: undefined, projectId: otherProjectId })
  ).toThrow('The approved recipient must match an observed project task')
  const receiveOnly = createOfflineProjectContextApproval({ ...input, handoff: undefined })
  expect(receiveOnly.approval.readExportSelection()).toBeNull()
  expect(receiveOnly.approval.readImportSelection()?.expected.taskId).toBe(selection.taskId)
  const owner = createOfflineProjectContextApproval(input)
  const map = owner.approval.readMap?.()
  expect(map?.tasks).toHaveLength(1)
  map?.tasks.pop()
  input.graph.nodes.length = 0
  expect(owner.approval.readMap?.()?.tasks).toHaveLength(1)
  const retire = vi.fn()
  owner.revoke()
  owner.approval.subscribeInvalidation?.(retire)
  expect(retire).toHaveBeenCalledOnce()
  expect(owner.approval.readMap?.()).toBeNull()
  expect(owner.approval.readExportSelection()).toBeNull()
  expect(owner.approval.readImportSelection()).toBeNull()
})

const startedEvent = {
  version: DEVELOPMENT_EVENT_VERSION,
  eventId: 'task-start',
  eventType: 'task.started',
  occurredAt: candidate.generatedAt,
  projectId: selection.projectId,
  taskId: selection.taskId,
  actor: { type: 'human', id: 'owner' },
  source: 'approved-offline-test',
  payload: {}
}

async function writeReplay(filePath: string, events: unknown[]) {
  const bytes = JSON.stringify(events)
  await writeFile(filePath, bytes, 'utf8')
  return { filePath, sha256: createHash('sha256').update(bytes).digest('hex') }
}

it('limits event identity to one approved replay and rejects conflicting evidence', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'offline-event-retry-'))
  try {
    const path = join(directory, 'events.json')
    const signal = new AbortController().signal
    const options = { projectId: selection.projectId }
    const changed = { ...startedEvent, taskId: 'other-task' }
    const conflict = await writeReplay(path, [
      startedEvent,
      { ...startedEvent, eventId: 'second' },
      changed
    ])
    await expect(loadApprovedOfflineProjectEvents(conflict, options, signal)).rejects.toThrow(
      'Approved offline project events are unavailable'
    )
    const valid = await writeReplay(path, [changed, changed])
    const owner = await loadApprovedOfflineProjectEvents(valid, options, signal)
    expect(owner.approval.readMap?.()?.tasks).toMatchObject([
      { taskId: changed.taskId, evidenceRefs: [startedEvent.eventId] }
    ])
    owner.revoke()
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('rejects an approved replay with a different digest, a foreign event, or a revoked lifetime', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'offline-event-pin-'))
  try {
    const path = join(directory, 'approved-events.json')
    const pin = await writeReplay(path, [startedEvent])
    const controller = new AbortController()
    const options = { projectId: selection.projectId }
    const denied = 'Approved offline project events are unavailable'
    const mixed = await writeReplay(path, [
      startedEvent,
      { ...startedEvent, eventId: 'task-foreign', projectId: otherProjectId }
    ])
    await expect(loadApprovedOfflineProjectEvents(pin, options, controller.signal)).rejects.toThrow(
      denied
    )
    await expect(
      loadApprovedOfflineProjectEvents(mixed, options, controller.signal)
    ).rejects.toThrow(denied)
    const malformed = await writeReplay(path, [startedEvent, { ...startedEvent, version: -1 }])
    await expect(
      loadApprovedOfflineProjectEvents(malformed, options, controller.signal)
    ).rejects.toThrow(denied)
    const valid = await writeReplay(path, [startedEvent])
    controller.abort()
    await expect(
      loadApprovedOfflineProjectEvents(valid, options, controller.signal)
    ).rejects.toThrow(denied)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})

it('transfers a handoff from an approved event file and prevents replies after revocation', async () => {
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
    const pin = await writeReplay(join(directory, 'approved-events.json'), [
      startedEvent,
      ...['task-a', 'task-b'].map((taskId) => ({
        ...startedEvent,
        eventId: `file-changed-${taskId}`,
        eventType: 'file.changed',
        taskId,
        payload: { path: 'src/login.ts', changeType: 'modified' }
      })),
      {
        ...startedEvent,
        eventId: 'test-failed',
        eventType: 'test.completed',
        occurredAt: candidate.expiresAt,
        payload: { status: 'failed', suite: 'app' }
      }
    ])
    const lifetime = new AbortController()
    const owner = await loadApprovedOfflineProjectEvents(pin, approvedInput(), lifetime.signal)
    const removeInvalidation = vi.fn()
    const options = {
      window,
      dialog: {
        showSaveDialog: async () => ({ canceled: false, filePath: path }),
        showOpenDialog: async () => {
          if (retireOnOpen) {
            lifetime.abort()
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
        ...owner.approval,
        subscribeInvalidation: (retire) => {
          const remove = owner.approval.subscribeInvalidation!(retire)
          return () => {
            remove()
            removeInvalidation()
          }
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
    await expect(api.loadMap(selection.projectId)).resolves.toMatchObject({
      projectId: selection.projectId,
      tasks: [
        {
          projectId: selection.projectId,
          taskId: selection.taskId,
          lifecycle: 'started',
          observedSignals: { failedTest: true }
        },
        { projectId: selection.projectId, taskId: 'task-b' }
      ],
      summary: { total: 2, started: 1, withFailedTests: 1 },
      impactSignals: [
        {
          projectId: selection.projectId,
          signalType: 'potential_file_overlap',
          affectedFiles: ['src/login.ts'],
          taskIds: ['task-a', 'task-b'],
          evidenceRefs: ['file-changed-task-a', 'file-changed-task-b']
        }
      ]
    })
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
    await expect(api.open(saved.pin, { ...resolved.recipient, generation: 2 })).resolves.toEqual({
      ok: false,
      reason: 'approval_unavailable'
    })
    retireOnOpen = true
    await expect(api.open(saved.pin, resolved.recipient)).resolves.toEqual({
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
