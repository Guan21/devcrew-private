import { lstatSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../shared/orca-profiles'

type ProfileInput = {
  packaged: boolean
  buildProfile: unknown
  platform: string
  serve: boolean
  relayStatus: string
  pairedCount: number | null
  userData: string
  environmentUserData: string
  canonicalUserData: string
  profileUserData: string
  storeFile: unknown
  active: {
    activeProfileId: string
    id: string
    kind: string
    profileDirectory: string
    dataFile: string
  } | null
}

export function inspectPersonalExecutionProfile(
  input: ProfileInput,
  readiness: { allowMissingDataFile?: boolean } = {}
): { root: string; database: string } | null {
  try {
    const active = input.active
    if (
      !input.packaged ||
      input.buildProfile !== 'default' ||
      !['win32', 'darwin'].includes(input.platform) ||
      input.serve ||
      input.relayStatus !== 'offline' ||
      input.pairedCount !== 0 ||
      !active ||
      active.activeProfileId !== DEFAULT_LOCAL_ORCA_PROFILE_ID ||
      active.id !== DEFAULT_LOCAL_ORCA_PROFILE_ID ||
      active.kind !== 'local'
    ) {
      return null
    }
    const spelling = (path: string) =>
      input.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path)
    const exact = (actual: unknown, expected: string) =>
      typeof actual === 'string' &&
      spelling(actual) === spelling(expected) &&
      !lstatSync(actual).isSymbolicLink() &&
      spelling(realpathSync.native(actual)) === spelling(expected)
    const root = realpathSync.native(input.userData)
    const directory = join(root, 'profiles', DEFAULT_LOCAL_ORCA_PROFILE_ID)
    const dataFile = join(directory, 'orca-data.json')
    const coherentDataFile = (actual: unknown) => {
      if (typeof actual !== 'string' || spelling(actual) !== spelling(dataFile)) {
        return false
      }
      try {
        return exact(actual, dataFile)
      } catch (error) {
        return (
          readiness.allowMissingDataFile === true &&
          (error as NodeJS.ErrnoException).code === 'ENOENT'
        )
      }
    }
    if (
      ![
        input.userData,
        input.environmentUserData,
        input.canonicalUserData,
        input.profileUserData
      ].every((path) => exact(path, root)) ||
      !exact(active.profileDirectory, directory) ||
      !coherentDataFile(active.dataFile) ||
      !coherentDataFile(input.storeFile)
    ) {
      return null
    }
    return { root, database: join(root, 'orchestration.db') }
  } catch {
    return null
  }
}
