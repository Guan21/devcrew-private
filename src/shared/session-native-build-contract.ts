export const SESSION_NATIVE_BUILD_MARKER = 'windows-personal-offline-v1'

export function resolveSessionNativeBuildMarker(
  env: Record<string, string | undefined>,
  platform: NodeJS.Platform
): string | null {
  return platform === 'win32' &&
    env.ORCA_BUILD_PROFILE === 'default' &&
    env.ORCA_ISOLATED_NATIVE_BUILD === SESSION_NATIVE_BUILD_MARKER
    ? SESSION_NATIVE_BUILD_MARKER
    : null
}

export function isSessionNativeDevelopmentBuild(profile: unknown, marker: unknown): boolean {
  return profile === 'default' && marker === SESSION_NATIVE_BUILD_MARKER
}
