import { dialog, ipcMain, type BrowserWindow } from 'electron'
import {
  registerOfflineContextHandoffIpc,
  type OfflineContextHandoffApproval
} from '../manual-context-handoff-ipc'
import {
  attachMainImpactReviewWindow,
  type MainImpactReviewApproval
} from './explicit-impact-review-window'

export function attachOfflineProjectReviewWindow(
  window: BrowserWindow,
  origin: Parameters<typeof attachMainImpactReviewWindow>[1],
  options: {
    impactReview?: MainImpactReviewApproval
    offlineContext?: OfflineContextHandoffApproval
  }
): (() => void) | undefined {
  let retireImpact: ReturnType<typeof attachMainImpactReviewWindow> | undefined
  let retireContext: (() => void) | undefined
  if (options.impactReview) {
    try {
      retireImpact = attachMainImpactReviewWindow(window, origin, options.impactReview)
    } catch {
      // Independent review capabilities can still attach.
    }
  }
  const context = options.offlineContext
  if (context && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    try {
      retireContext = registerOfflineContextHandoffIpc(ipcMain, {
        window,
        dialog,
        approval: {
          ...context,
          ...origin,
          readExportSelection: () => {
            const handoff = context.readExportSelection()
            const selection = handoff?.selection
            if (
              !context.includeLinkedImpactReview ||
              !handoff ||
              !selection ||
              typeof selection !== 'object'
            ) {
              return handoff
            }
            const { projectId, taskId } = selection as { projectId?: unknown; taskId?: unknown }
            const review =
              typeof projectId === 'string' && typeof taskId === 'string'
                ? retireImpact?.readContextReview(projectId, taskId)
                : undefined
            return review ? { ...handoff, impactSession: review } : handoff
          }
        }
      })
    } catch {
      // A rejected binding leaves the Impact owner available.
    }
  }
  if (retireImpact || retireContext) {
    return () => {
      try {
        retireImpact?.()
      } finally {
        retireContext?.()
      }
    }
  }
  return undefined
}
