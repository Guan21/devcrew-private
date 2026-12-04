import { describe, expect, it } from 'vitest'
import {
  SESSION_NATIVE_BUILD_MARKER,
  isSessionNativeDevelopmentBuild,
  resolveSessionNativeBuildMarker
} from './session-native-build-contract'

describe('isolated native development compilation contract', () => {
  const approved = {
    ORCA_BUILD_PROFILE: 'default',
    ORCA_ISOLATED_NATIVE_BUILD: 'windows-personal-offline-v1'
  }
  it('requires the explicit versioned Windows build input independently of default', () => {
    expect(resolveSessionNativeBuildMarker(approved, 'win32')).toBe(SESSION_NATIVE_BUILD_MARKER)
    for (const env of [
      {},
      { ORCA_BUILD_PROFILE: 'default' },
      { ...approved, ORCA_ISOLATED_NATIVE_BUILD: '1' },
      { ...approved, ORCA_BUILD_PROFILE: 'corporate' },
      { ...approved, ORCA_BUILD_PROFILE: 'personal' },
      { ...approved, ORCA_BUILD_PROFILE: undefined }
    ]) {
      expect(resolveSessionNativeBuildMarker(env, 'win32')).toBe(null)
    }
    expect(resolveSessionNativeBuildMarker(approved, 'linux')).toBe(null)
    expect(resolveSessionNativeBuildMarker(approved, 'darwin')).toBe(null)
  })
  it('accepts only the compiled default and exact independent marker pair', () => {
    expect(isSessionNativeDevelopmentBuild('default', SESSION_NATIVE_BUILD_MARKER)).toBe(true)
    for (const profile of ['corporate', 'personal', undefined, null]) {
      expect(isSessionNativeDevelopmentBuild(profile, SESSION_NATIVE_BUILD_MARKER)).toBe(false)
    }
    for (const marker of [null, undefined, true, 'personal', 'wrong']) {
      expect(isSessionNativeDevelopmentBuild('default', marker)).toBe(false)
    }
  })
})
