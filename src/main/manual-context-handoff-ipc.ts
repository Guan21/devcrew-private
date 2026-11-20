import { isDeepStrictEqual } from 'node:util'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron'
import { SHARED_CONTEXT_V1_MAX_BYTES } from '../shared/shared-project-context/context-v1'
import { buildManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  type ContextHandoffRecipient
} from '../shared/shared-project-context/manual-handoff-ipc'
import { verifyProjectSourceWindowDocument } from './github/project-source-window-document'
import { createManualContextHandoffDialogs } from './manual-context-handoff-dialog'

type Dialogs = ReturnType<typeof createManualContextHandoffDialogs>
type DialogInputs = Parameters<typeof createManualContextHandoffDialogs>
type Approval = DialogInputs[2] &
  Readonly<{
    readExportSelection: Parameters<Dialogs['save']>[1]
    readImportSelection: Parameters<Dialogs['open']>[1]
  }>

export function registerOfflineContextHandoffIpc(
  ipc: Pick<IpcMain, 'handle' | 'removeHandler'>,
  options: Readonly<{
    window: BrowserWindow
    dialog: DialogInputs[1]
    approval?: Approval
    readNow?: () => number
  }>
): (() => void) | undefined {
  const { window, dialog, approval, readNow = Date.now } = options
  if (!approval) {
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
  const authorized = (event: IpcMainInvokeEvent) =>
    active &&
    event.sender === contents &&
    verifyProjectSourceWindowDocument(document, event.sender, event.senderFrame) &&
    active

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
      window.removeListener('closed', dispose)
      ipc.removeHandler(OFFLINE_CONTEXT_HANDOFF_CHANNEL)
    }
  }
  window.once('closed', dispose)
  return dispose
}
