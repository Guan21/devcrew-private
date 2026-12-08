import { app } from 'electron'
import { getAppEnvironment } from '../../shared/app-environment'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { mainProcessState as state } from '../startup/main-process-state'
import { inspectPersonalExecutionProfile } from './personal-execution-profile'

export function readPersonalExecutionProfile() {
  try {
    const active = state.activeOrcaProfile
    const registry = state.runtimeRpc?.getDeviceRegistry()
    return inspectPersonalExecutionProfile({
      packaged: app.isPackaged,
      buildProfile: (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__,
      platform: process.platform,
      serve: state.isServeMode,
      relayStatus: state.desktopRelayStatus,
      pairedCount: registry ? registry.listDevices().length : null,
      userData: app.getPath('userData'),
      environmentUserData: getAppEnvironment().getPath('userData'),
      canonicalUserData: getCanonicalUserDataPath(),
      profileUserData: getProfileUserDataPath(),
      storeFile: (state.store as unknown as { runtime?: { dataFile?: string } })?.runtime?.dataFile,
      active: active
        ? {
            activeProfileId: active.index.activeProfileId,
            id: active.profile.id,
            kind: active.profile.kind,
            profileDirectory: active.profileDirectory,
            dataFile: active.dataFile
          }
        : null
    })
  } catch {
    return null
  }
}
