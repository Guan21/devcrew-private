import {
  hydrateShellPath,
  mergePathSegments,
  type HydrationResult
} from '../startup/hydrate-shell-path'
import { invalidatePersistedWindowsPathCache } from '../pty/windows-environment-path'

export async function hydrateShellPathForAgentDetection(force = false) {
  let hydration: HydrationResult
  try {
    hydration = force ? await hydrateShellPath({ force: true }) : await hydrateShellPath()
  } catch (error) {
    if (process.platform !== 'win32') {
      throw error
    }
    hydration = { ok: false, segments: [], failureReason: 'spawn_error' }
  }
  if (force && process.platform === 'win32') {
    // The next local lookup merges the registry into its own environment.
    invalidatePersistedWindowsPathCache()
  }
  const added = hydration.ok ? mergePathSegments(hydration.segments) : []
  return { hydration, added }
}
