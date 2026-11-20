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
  let retireImpact: (() => void) | null = null
  let retireContext: (() => void) | undefined
  if (options.impactReview) {
    try {
      retireImpact = attachMainImpactReviewWindow(window, origin, options.impactReview)
    } catch {
      // Independent review capabilities can still attach.
    }
  }
  if (options.offlineContext && !window.isDestroyed() && !window.webContents.isDestroyed()) {
    try {
      retireContext = registerOfflineContextHandoffIpc(ipcMain, {
        window,
        dialog,
        approval: { ...options.offlineContext, ...origin }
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
}
