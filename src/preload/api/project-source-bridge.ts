import { ipcRenderer } from 'electron'
import { getOrcaBuildProfile } from '../../shared/corporate-build-profile'
import {
  PROJECT_SOURCE_REFRESH_CHANNEL,
  PROJECT_SOURCE_REGISTER_CHANNEL
} from '../../shared/github/project-source-ipc-contract'
import type { ProjectSourceApi } from './project-source-api'
import { createOfflineContextHandoffApi } from '../manual-context-handoff-api'
import { createImpactReviewSubscription } from './impact-review-subscription'
import { LAN_TEAM_CHANNEL, type LanTeamApi } from '../../shared/lan-team'

const lanTeam: LanTeamApi = {
  async command(input) {
    if (getOrcaBuildProfile() !== 'corporate') {
      try {
        return await ipcRenderer.invoke(LAN_TEAM_CHANNEL, input)
      } catch {
        // The pinned Main window may have retired.
      }
    }
    return { mode: 'idle', addresses: [], error: 'unavailable' }
  }
}

/** Renderer never supplies Project, Repository, PR, HEAD, token or revision values. */
export const projectSourceApi: ProjectSourceApi = {
  ...(getOrcaBuildProfile() !== 'corporate' &&
  !process.defaultApp &&
  globalThis.window?.location.protocol === 'file:' &&
  window.top === window
    ? { lanTeam }
    : {}),
  ...(getOrcaBuildProfile() === 'corporate'
    ? {}
    : { offlineContext: createOfflineContextHandoffApi(ipcRenderer) }),
  subscribeImpactReview: (projectId, listener) =>
    getOrcaBuildProfile() === 'corporate'
      ? () => {}
      : createImpactReviewSubscription(ipcRenderer, window, () => crypto.randomUUID())(
          projectId,
          listener
        ),
  registerSelected: () =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ status: 'disabled' })
      : ipcRenderer.invoke(PROJECT_SOURCE_REGISTER_CHANNEL),
  refreshSelected: () =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ status: 'disabled' })
      : ipcRenderer.invoke(PROJECT_SOURCE_REFRESH_CHANNEL)
}
