import { app } from 'electron'
import { getOrcaBuildProfile } from '../../shared/corporate-build-profile'
import type { loadApprovedOfflineProjectEvents } from '../offline-project-event-approval'
import type { OfflineContextHandoffApproval } from '../manual-context-handoff-ipc'
import type { TeamDesktopAccess } from '../offline-team-project-desktop'
import { initializeMainProcessI18nAndMenu } from './main-process-i18n-menu'
import type { MainImpactReviewApproval } from '../github/explicit-impact-review-window'
import { mainProcessState as state } from './main-process-state'
import { initializeReadyFoundation } from './main-process-ready-foundation'
import { initializeReadyRuntimeServices } from './main-process-ready-runtime'
import {
  initializeMainProcessRuntimeLaunch,
  type MainProcessRuntimeLaunchOptions
} from './main-process-runtime-launch'

type EventReplay = {
  pin: Parameters<typeof loadApprovedOfflineProjectEvents>[0]
  project: Parameters<typeof loadApprovedOfflineProjectEvents>[1]
  signal: AbortSignal
}
type OfflineContextStartup =
  | OfflineContextHandoffApproval
  | { approvedEventReplay: EventReplay }
  | { approvedTeam: TeamDesktopAccess }

/** Runs the ready-phase composition in the same dependency order as the legacy entry point. */
export async function initializeMainProcessReady(
  options: MainProcessRuntimeLaunchOptions,
  impactReview?: MainImpactReviewApproval,
  offlineContext?: OfflineContextStartup
): Promise<void> {
  let approval: OfflineContextHandoffApproval | undefined
  let revoke: (() => void) | undefined
  if (offlineContext && 'approvedTeam' in offlineContext) {
    if (app.isPackaged && !state.isServeMode && getOrcaBuildProfile() !== 'corporate') {
      try {
        const { openTeamDesktopAccess } = await import('../offline-team-project-desktop')
        const owner = await openTeamDesktopAccess(offlineContext.approvedTeam)
        approval = owner.approval
        revoke = owner.revoke
        app.once('will-quit', owner.revoke)
      } catch {
        console.warn('Approved Team Map is unavailable')
      }
    }
  } else if (offlineContext && 'approvedEventReplay' in offlineContext) {
    if (app.isPackaged && !state.isServeMode && getOrcaBuildProfile() !== 'corporate') {
      try {
        const { pin, project, signal } = offlineContext.approvedEventReplay
        const { loadApprovedOfflineProjectEvents } =
          await import('../offline-project-event-approval')
        const owner = await loadApprovedOfflineProjectEvents(pin, project, signal)
        approval = owner.approval
        revoke = owner.revoke
      } catch {
        console.warn('Approved offline Project Context is unavailable')
      }
    }
  } else {
    approval = offlineContext
  }
  try {
    await initializeReadyFoundation(impactReview, approval)
    await initializeReadyRuntimeServices()
    // Why concurrent: window creation reads no translated string and no menu item, and both the
    // native menu and the tray only become reachable once the window shows.
    const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
    state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
    await Promise.all([i18nAndMenuReady, initializeMainProcessRuntimeLaunch(options)])
  } catch (error) {
    revoke?.()
    throw error
  }
}
