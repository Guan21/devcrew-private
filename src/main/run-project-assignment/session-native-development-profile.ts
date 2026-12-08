import { app } from 'electron'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-environment'
import { isSessionNativeDevelopmentBuild } from '../../shared/session-native-build-contract'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../shared/orca-profiles'
import { mainProcessState as state } from '../startup/main-process-state'
import {
  getOrcaProfileDataFile,
  getOrcaProfileDirectory,
  getOrcaProfilesDirectory
} from '../orca-profiles/profile-storage-paths'
export const SESSION_NATIVE_PROFILE = 'C:/dae9/profile'
const canonical = (path: string): string => realpathSync.native(path).toLowerCase()
const spelling = (path: string): string => path.replaceAll('\\', '/').toLowerCase()
const fixedPath = (actual: unknown, expected: string): boolean =>
  typeof actual === 'string' &&
  spelling(actual) === spelling(expected) &&
  !lstatSync(expected).isSymbolicLink() &&
  spelling(canonical(actual)) === spelling(expected)

function fixedProfileStore(file: unknown): boolean {
  const active = state.activeOrcaProfile
  const profiles = getOrcaProfilesDirectory(SESSION_NATIVE_PROFILE)
  const directory = getOrcaProfileDirectory(DEFAULT_LOCAL_ORCA_PROFILE_ID, SESSION_NATIVE_PROFILE)
  const dataFile = getOrcaProfileDataFile(DEFAULT_LOCAL_ORCA_PROFILE_ID, SESSION_NATIVE_PROFILE)
  return (
    active?.index.activeProfileId === DEFAULT_LOCAL_ORCA_PROFILE_ID &&
    active.profile.id === DEFAULT_LOCAL_ORCA_PROFILE_ID &&
    active.profile.kind === 'local' &&
    fixedPath(app.getPath('userData'), SESSION_NATIVE_PROFILE) &&
    fixedPath(getAppEnvironment().getPath('userData'), SESSION_NATIVE_PROFILE) &&
    fixedPath(profiles, profiles) &&
    fixedPath(active.profileDirectory, directory) &&
    fixedPath(active.dataFile, dataFile) &&
    fixedPath(file, dataFile)
  )
}

export function sessionNativeDevelopmentPolicy(): boolean {
  try {
    const store = state.store
    const file = (store as unknown as { runtime?: { dataFile?: string } })?.runtime?.dataFile
    const config = JSON.parse(
      readFileSync(join(SESSION_NATIVE_PROFILE, 'session-native.json'), 'utf8')
    )
    return (
      process.platform === 'win32' &&
      !app.isPackaged &&
      isSessionNativeDevelopmentBuild(
        (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__,
        (globalThis as { __ORCA_ISOLATED_NATIVE_BUILD__?: unknown }).__ORCA_ISOLATED_NATIVE_BUILD__
      ) &&
      !state.isServeMode &&
      state.desktopRelayStatus === 'offline' &&
      !!state.runtimeRpc?.getDeviceRegistry() &&
      state.runtimeRpc.getDeviceRegistry()!.listDevices().length === 0 &&
      fixedProfileStore(file) &&
      config?.schemaVersion === 1 &&
      config.enabled === true &&
      Object.keys(config).length === 2
    )
  } catch {
    return false
  }
}
