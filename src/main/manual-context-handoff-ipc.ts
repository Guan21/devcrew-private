import { isDeepStrictEqual } from 'node:util'
import type { BrowserWindow, Event, IpcMain, IpcMainInvokeEvent } from 'electron'
import { SHARED_CONTEXT_V1_MAX_BYTES } from '../shared/shared-project-context/context-v1'
import { buildManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  OFFLINE_CONTEXT_RETIRE_CHANNEL,
  OFFLINE_TEAM_MAP_CHANNEL,
  type ContextHandoffRecipient,
  type OfflineProjectMapSnapshot
} from '../shared/shared-project-context/manual-handoff-ipc'
import { verifyProjectSourceWindowDocument } from './github/project-source-window-document'
import { createManualContextHandoffDialogs } from './manual-context-handoff-dialog'

type Dialogs = ReturnType<typeof createManualContextHandoffDialogs>
type DialogInputs = Parameters<typeof createManualContextHandoffDialogs>
export type OfflineContextHandoffApproval = Readonly<{
  /** Explicit Main consent to include separately authorized Impact evidence in the portable file. */
  includeLinkedImpactReview?: boolean
  readExportSelection: Parameters<Dialogs['save']>[1]
  readImportSelection: Parameters<Dialogs['open']>[1]
  readMap?: () => OfflineProjectMapSnapshot | null
  watchTeamMap?: (
    projectId: string,
    signal: AbortSignal
  ) => AsyncIterable<
    | { type: 'map'; snapshot: OfflineProjectMapSnapshot; isCurrent?: () => boolean }
    | { type: 'retired' }
    | { type: 'reset' }
  > | null
  subscribeInvalidation?: (retire: () => void) => () => void
}>

export function registerOfflineContextHandoffIpc(
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
  options: Readonly<{
    window: BrowserWindow
    dialog: DialogInputs[1]
    approval?: OfflineContextHandoffApproval & DialogInputs[2]
    readNow?: () => number
  }>
): (() => void) | undefined {
  const { window, dialog, approval, readNow = Date.now } = options
  if (!approval || typeof approval.subscribeInvalidation !== 'function') {
    return undefined
  }
  const contents = window.webContents
  const document = {
    expectedDocumentUrl: approval.expectedDocumentUrl,
    currentAppProfile: approval.currentAppProfile,
    approvedWindow: window,
    approvedSession: contents.session
  }
  const dialogs = createManualContextHandoffDialogs(window, dialog, document)
  const unavailable = { ok: false, reason: 'approval_unavailable' } as const
  const invalid = { ok: false, reason: 'invalid_input' } as const
  let active = true
  let pending = false
  let mapWatch: { id: number; controller: AbortController } | undefined
  let unsubscribe: (() => void) | undefined
  const authorized = (event: IpcMainInvokeEvent) =>
    active &&
    event.sender === contents &&
    verifyProjectSourceWindowDocument(document, event.sender, event.senderFrame) &&
    active

  function stopWatching() {
    const previous = mapWatch
    mapWatch = undefined
    previous?.controller.abort()
  }

  function retireDocumentMap(_event: Event, _url: string, inPlace: boolean, mainFrame: boolean) {
    if (mainFrame && !inPlace) {
      stopWatching()
    }
  }

  function mapMatches(
    snapshot: OfflineProjectMapSnapshot | null | undefined,
    projectId: string
  ): snapshot is OfflineProjectMapSnapshot {
    return (
      snapshot?.projectId === projectId &&
      snapshot.tasks.every((task) => task.projectId === projectId) &&
      snapshot.impactSignals?.every((signal) => signal.projectId === projectId) !== false
    )
  }

  const readRecipient = (event: IpcMainInvokeEvent): ContextHandoffRecipient | null => {
    const selection = authorized(event) ? approval.readImportSelection() : null
    if (!selection || !authorized(event)) {
      return null
    }
    const { projectId, taskId, contextId, revision, targetProvider } = selection.expected
    return {
      expected: { projectId, taskId, contextId, revision, targetProvider },
      generation: selection.generation
    }
  }

  ipc.handle(OFFLINE_CONTEXT_HANDOFF_CHANNEL, async (event, action: unknown, payload: unknown) => {
    if (action === 'loadMap') {
      if (typeof unsubscribe !== 'function' || !authorized(event) || typeof payload !== 'string') {
        return null
      }
      try {
        const snapshot = approval.readMap?.()
        return mapMatches(snapshot, payload) && authorized(event) ? snapshot : null
      } catch {
        return null
      }
    }
    if (action === 'stopTeamMap') {
      if (mapWatch?.id === payload && authorized(event)) {
        stopWatching()
      }
      return false
    }
    if (action === 'watchTeamMap') {
      if (
        !approval.watchTeamMap ||
        typeof unsubscribe !== 'function' ||
        !authorized(event) ||
        !payload ||
        typeof payload !== 'object'
      ) {
        return false
      }
      const { id, projectId } = payload as Record<string, unknown>
      if (
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        id < 1 ||
        typeof projectId !== 'string'
      ) {
        return false
      }
      stopWatching()
      const controller = new AbortController()
      try {
        const stream = approval.watchTeamMap(projectId, controller.signal)
        if (!stream || !authorized(event)) {
          controller.abort()
          return false
        }
        const watch = { id, controller }
        mapWatch = watch
        const current = () => authorized(event) && mapWatch === watch && !controller.signal.aborted
        void (async () => {
          try {
            for await (const update of stream) {
              if (!current() || update.type === 'retired') {
                break
              }
              if (update.type === 'reset') {
                contents.send(OFFLINE_TEAM_MAP_CHANNEL, id, null)
                continue
              }
              if (!mapMatches(update.snapshot, projectId) || update.isCurrent?.() === false) {
                break
              }
              contents.send(OFFLINE_TEAM_MAP_CHANNEL, id, update.snapshot)
            }
          } catch {
            // A failed source clears the current Map.
          } finally {
            if (mapWatch === watch) {
              try {
                if (current()) {
                  contents.send(OFFLINE_TEAM_MAP_CHANNEL, id, null)
                }
              } catch {
                // The document may have closed.
              } finally {
                if (mapWatch === watch) {
                  stopWatching()
                }
              }
            }
          }
        })()
        return true
      } catch {
        controller.abort()
        return false
      }
    }
    if (!authorized(event)) {
      return unavailable
    }
    if (pending) {
      return { ok: false, reason: 'busy' }
    }
    pending = true
    try {
      if (action === 'preview' || action === 'recipient') {
        if (!payload || typeof payload !== 'object') {
          return invalid
        }
        const { projectId, taskId } = payload as Record<string, unknown>
        if (
          typeof projectId !== 'string' ||
          !projectId.length ||
          typeof taskId !== 'string' ||
          !taskId.length
        ) {
          return invalid
        }
        if (action === 'recipient') {
          const recipient = readRecipient(event)
          return recipient?.expected.projectId === projectId && recipient.expected.taskId === taskId
            ? { ok: true, recipient }
            : unavailable
        }
        const current = approval.readExportSelection()
        if (!current || !authorized(event)) {
          return unavailable
        }
        const result = buildManualContextExportPreview(
          current.selection,
          current.candidate,
          readNow(),
          current.impactSession
        )
        if (
          !result.ok ||
          result.document.kind !== 'handoff' ||
          result.document.projectId !== projectId ||
          result.document.taskId !== taskId
        ) {
          return unavailable
        }
        return authorized(event) ? result : unavailable
      }
      if (action === 'open') {
        if (!payload || typeof payload !== 'object') {
          return invalid
        }
        const { sha256, recipient } = payload as Record<string, unknown>
        if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256) || !recipient) {
          return invalid
        }
        const readPinnedRecipient = () => {
          const current = readRecipient(event)
          return current && isDeepStrictEqual(current, recipient) ? current : null
        }
        const result = await dialogs.open({ sha256 }, readPinnedRecipient, readNow)
        return readPinnedRecipient() ? result : unavailable
      }
      if (action !== 'save' || payload === null || typeof payload !== 'object') {
        return invalid
      }
      const { json, selectionGeneration } = payload as Record<string, unknown>
      if (
        typeof json !== 'string' ||
        json.length > SHARED_CONTEXT_V1_MAX_BYTES ||
        typeof selectionGeneration !== 'number' ||
        !Number.isSafeInteger(selectionGeneration) ||
        selectionGeneration < 0
      ) {
        return invalid
      }
      const result = await dialogs.save(
        { json, selectionGeneration },
        () => (authorized(event) ? approval.readExportSelection() : null),
        readNow
      )
      return authorized(event) ? result : unavailable
    } catch {
      return unavailable
    } finally {
      pending = false
    }
  })

  function dispose(): void {
    if (active) {
      active = false
      stopWatching()
      window.removeListener('closed', dispose)
      contents.removeListener('did-start-navigation', retireDocumentMap)
      contents.removeListener('render-process-gone', stopWatching)
      ipc.removeHandler(OFFLINE_CONTEXT_HANDOFF_CHANNEL)
      try {
        if (!contents.isDestroyed()) {
          contents.send(OFFLINE_CONTEXT_RETIRE_CHANNEL)
        }
      } catch {
        // The renderer may already be gone.
      } finally {
        unsubscribe?.()
      }
    }
  }
  window.once('closed', dispose)
  contents.on('did-start-navigation', retireDocumentMap)
  contents.on('render-process-gone', stopWatching)
  try {
    const detach = approval.subscribeInvalidation(dispose)
    if (active) {
      unsubscribe = detach
    } else {
      detach?.()
    }
  } catch (error) {
    dispose()
    throw error
  }
  return dispose
}
