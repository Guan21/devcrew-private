import type { OfflineContextHandoffApproval } from '../manual-context-handoff-ipc'
import { initializeMainProcessI18nAndMenu } from './main-process-i18n-menu'
import type { MainImpactReviewApproval } from '../github/explicit-impact-review-window'
import { mainProcessState as state } from './main-process-state'
import { initializeReadyFoundation } from './main-process-ready-foundation'
import { initializeReadyRuntimeServices } from './main-process-ready-runtime'
import {
  initializeMainProcessRuntimeLaunch,
  type MainProcessRuntimeLaunchOptions
} from './main-process-runtime-launch'

/** Runs the ready-phase composition in the same dependency order as the legacy entry point. */
export async function initializeMainProcessReady(
  options: MainProcessRuntimeLaunchOptions,
  impactReview?: MainImpactReviewApproval,
  offlineContext?: OfflineContextHandoffApproval
): Promise<void> {
  await initializeReadyFoundation(impactReview, offlineContext)
  await initializeReadyRuntimeServices()
  // Why concurrent: window creation reads no translated string and no menu item, and both the
  // native menu and the tray only become reachable once the window shows — so serializing them
  // ahead of openMainWindow only delayed the renderer (8 ms in English, more for a lazy locale).
  const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
  state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
  await Promise.all([i18nAndMenuReady, initializeMainProcessRuntimeLaunch(options)])
}
