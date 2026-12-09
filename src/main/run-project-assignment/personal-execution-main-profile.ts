import { app } from 'electron'
import { getAppEnvironment } from '../../shared/app-environment'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { mainProcessState as state } from '../startup/main-process-state'
import { inspectPersonalExecutionProfile } from './personal-execution-profile'
import { lstatSync } from 'node:fs'
import { flushActiveProfileBeforeFileMutation } from '../orca-profiles/profile-persistence-deadline'

function inspectMainProfile(allowMissingDataFile = false) {
  try {
    const active = state.activeOrcaProfile
    const registry = state.runtimeRpc?.getDeviceRegistry()
    return inspectPersonalExecutionProfile(
      {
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
        storeFile: (state.store as unknown as { runtime?: { dataFile?: string } })?.runtime
          ?.dataFile,
        active: active
          ? {
              activeProfileId: active.index.activeProfileId,
              id: active.profile.id,
              kind: active.profile.kind,
              profileDirectory: active.profileDirectory,
              dataFile: active.dataFile
            }
          : null
      },
      { allowMissingDataFile }
    )
  } catch {
    return null
  }
}

export function readPersonalExecutionProfile() {
  return inspectMainProfile()
}

const persistenceReadiness = new WeakMap<object, Promise<void>>()

// Admission stays strict; only the initialized Store may make its fresh profile durable.
export function afterPersonalExecutionProfilePersistence(
  current: () => boolean,
  ready: () => void
): () => void {
  let disposed = false
  const dispose = () => {
    disposed = true
  }
  const store = state.store,
    active = state.activeOrcaProfile
  const coherent = inspectMainProfile(true)
  if (!store || !active || !coherent || !current()) {
    return dispose
  }
  try {
    lstatSync(active.dataFile)
    return dispose
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      return dispose
    }
  }
  let barrier = persistenceReadiness.get(store)
  if (!barrier) {
    barrier = flushActiveProfileBeforeFileMutation(store)
    persistenceReadiness.set(store, barrier)
  }
  void barrier
    .then(() => {
      const profile = readPersonalExecutionProfile()
      if (
        !disposed &&
        current() &&
        state.store === store &&
        state.activeOrcaProfile === active &&
        profile?.root === coherent.root &&
        profile.database === coherent.database
      ) {
        disposed = true
        ready()
      }
    })
    .catch(() => {})
  return dispose
}
