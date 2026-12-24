import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { filterPreloadApiForBuildProfile } from './corporate-preload-api-filter'
import {
  getOrcaBuildProfile,
  isCapabilityEnabledForBuildProfile,
  isTopLevelViewEnabledForBuildProfile
} from '../shared/corporate-build-profile'
import { corporateIntegrationFailure } from '../shared/corporate-integration-policy'
import {
  normalizeTaskProviderSettings,
  normalizeVisibleTaskProviders,
  resolveVisibleTaskProvider,
  restoreAvailableDefaultTaskProvider
} from '../shared/task-providers'

describe('DevCrew desktop profile', () => {
  beforeEach(() => {
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
    vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  it('pins the desktop scope and preserves a stricter corporate stamp', () => {
    expect(getOrcaBuildProfile()).toBe('devcrew')
    for (const key of [
      'speech',
      'plugins',
      'mobile',
      'emulator',
      'computer-use',
      'telemetry',
      'ssh-remote',
      'cloud-relay',
      'linear',
      'star-nag'
    ] as const) {
      expect(isCapabilityEnabledForBuildProfile(key)).toBe(false)
    }
    for (const key of ['jira', 'skills', 'native-chat', 'ai-vault'] as const) {
      expect(isCapabilityEnabledForBuildProfile(key)).toBe(true)
    }
    expect(isTopLevelViewEnabledForBuildProfile('mobile')).toBe(false)
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'corporate')
    expect(getOrcaBuildProfile()).toBe('corporate')
    expect(isCapabilityEnabledForBuildProfile('jira')).toBe(false)
  })
  it('keeps local tools and Team intact while denying obsolete renderer requests', async () => {
    const invoke = vi.fn(async () => undefined)
    const namespace = { invoke }
    const retained = {
      projectSource: { lanTeam: namespace },
      harnessControl: namespace,
      runProjectAssignment: namespace,
      sessionNativeExecution: namespace,
      jira: namespace,
      skills: namespace,
      aiVault: namespace,
      nativeChat: namespace
    }
    const blocked = {
      ssh: namespace,
      speech: namespace,
      mobile: namespace,
      plugins: namespace,
      computerUsePermissions: namespace,
      emulator: namespace,
      linear: namespace
    }
    const api = filterPreloadApiForBuildProfile({
      ...retained,
      ...blocked,
      remoteWorkspace: { clientId: invoke }
    })
    expect(api).not.toHaveProperty('remoteWorkspace')
    for (const key of Object.keys(retained) as (keyof typeof retained)[]) {
      expect(api[key]).toBe(retained[key])
    }
    for (const key of Object.keys(blocked) as (keyof typeof blocked)[]) {
      await expect(api[key].invoke()).rejects.toThrow('disabled')
    }
    expect(invoke).not.toHaveBeenCalled()
  })
  it('preserves stored preferences while skipping Linear on restore and retaining Jira', () => {
    const old = { visibleTaskProviders: ['linear'], defaultTaskSource: 'linear' }
    expect(normalizeTaskProviderSettings(old)).toEqual(old)
    expect(normalizeVisibleTaskProviders(old.visibleTaskProviders)).toEqual([
      'github',
      'gitlab',
      'jira'
    ])
    expect(resolveVisibleTaskProvider('linear', ['linear', 'jira'])).toBe('jira')
    expect(
      restoreAvailableDefaultTaskProvider(
        ['jira'],
        { gitlabInstalled: true, linearConnected: true },
        'linear'
      )
    ).toEqual(['jira'])
    expect(corporateIntegrationFailure('linear')).toBeInstanceOf(Error)
    expect(corporateIntegrationFailure('jira')).toBeNull()
  })
})
