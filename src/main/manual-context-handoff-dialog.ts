import type { BrowserWindow, Dialog } from 'electron'
import { confirmManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  exportApprovedManualContextHandoffFile,
  importSelectedManualContextHandoffFile
} from './manual-context-handoff-file'

type ExportInput = Parameters<typeof exportApprovedManualContextHandoffFile>
type ExportSelection = Omit<NonNullable<ReturnType<ExportInput[1]>>, 'path'>
type ImportInput = Parameters<typeof importSelectedManualContextHandoffFile>
type ImportSelection = Readonly<{
  expected: ImportInput[1]
  generation: number
}>
type HandoffDialog = Pick<Dialog, 'showOpenDialog' | 'showSaveDialog'>

const filters = [{ name: 'Context handoff', extensions: ['json'] }]

export function createManualContextHandoffDialogs(window: BrowserWindow, dialog: HandoffDialog) {
  return {
    async save(
      reviewed: ExportInput[0],
      readSelection: () => ExportSelection | null,
      readNow: () => number = Date.now
    ) {
      const selection = window.isDestroyed() ? null : readSelection()
      if (!selection) {
        return { ok: false, reason: 'approval_unavailable' } as const
      }
      const session = selection.impactSession
      const snapshot = { json: reviewed.json, selectionGeneration: reviewed.selectionGeneration }
      const confirmed = confirmManualContextExportPreview(
        snapshot,
        selection.selection,
        selection.candidate,
        readNow(),
        session
      )
      if (!confirmed.ok) {
        return confirmed
      }
      if (confirmed.document.kind !== 'handoff') {
        return { ok: false, reason: 'not_handoff' } as const
      }
      const picked = await dialog
        .showSaveDialog(window, {
          title: 'Save Context handoff',
          defaultPath: 'context-handoff.json',
          filters
        })
        .catch(() => null)
      if (!picked) {
        return { ok: false, reason: 'file_unavailable' } as const
      }
      if (picked.canceled || !picked.filePath) {
        return { ok: false, reason: 'cancelled' } as const
      }
      const path = picked.filePath
      return exportApprovedManualContextHandoffFile(
        snapshot,
        () => {
          const current = window.isDestroyed() ? null : readSelection()
          return current && current.impactSession === session ? { ...current, path } : null
        },
        readNow
      )
    },

    async open(
      pin: ImportInput[2],
      readSelection: () => ImportSelection | null,
      readNow: () => number = Date.now
    ) {
      const selection = window.isDestroyed() ? null : readSelection()
      if (!selection) {
        return { ok: false, reason: 'approval_unavailable' } as const
      }
      const { generation } = selection
      const expected = { ...selection.expected }
      const digest = { sha256: pin.sha256 }
      const stillCurrent = (): boolean => {
        const current = window.isDestroyed() ? null : readSelection()
        return (
          current !== null &&
          current.generation === generation &&
          current.expected.projectId === expected.projectId &&
          current.expected.taskId === expected.taskId &&
          current.expected.contextId === expected.contextId &&
          current.expected.targetProvider === expected.targetProvider &&
          current.expected.revision === expected.revision
        )
      }
      const picked = await dialog
        .showOpenDialog(window, {
          title: 'Open Context handoff',
          properties: ['openFile'],
          filters
        })
        .catch(() => null)
      if (!picked) {
        return { ok: false, reason: 'file_unavailable' } as const
      }
      if (picked.canceled) {
        return { ok: false, reason: 'cancelled' } as const
      }
      const [path] = picked.filePaths
      if (!path || picked.filePaths.length !== 1) {
        return { ok: false, reason: 'file_unavailable' } as const
      }
      if (!stillCurrent()) {
        return { ok: false, reason: 'approval_unavailable' } as const
      }
      const result = await importSelectedManualContextHandoffFile(path, expected, digest, readNow)
      return stillCurrent() ? result : ({ ok: false, reason: 'approval_unavailable' } as const)
    }
  }
}
