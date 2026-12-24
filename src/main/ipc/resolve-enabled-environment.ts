import { isCapabilityEnabledForBuildProfile } from '../../shared/corporate-build-profile'
import { resolveEnvironment } from '../../shared/runtime-environment-store'

// Internal callers (Skills and orchestration) do not go through the IPC registration gate.
export function resolveEnabledEnvironment(
  userDataPath: string,
  selector: string
): ReturnType<typeof resolveEnvironment> {
  if (!isCapabilityEnabledForBuildProfile('cloud-relay')) {
    throw new Error('Remote environments are unavailable in this build.')
  }
  return resolveEnvironment(userDataPath, selector)
}
