import { afterEach, describe, expect, it, vi } from 'vitest'
import { isSettingsSectionEnabled } from '@/components/settings/settings-section-visibility'
import { buildSettingsNavigationMetadata } from './useSettingsNavigationMetadata'

describe('DevCrew settings visibility', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('filters unavailable desktop sections from navigation and direct links while retaining Jira and diagnostics', () => {
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
    vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
    const sections = buildSettingsNavigationMetadata({
      isMac: false,
      isWindows: true,
      isWebClient: false,
      isLinearConnected: true,
      repos: []
    })
    const ids = sections.map((section) => section.id)
    for (const hidden of [
      'linear',
      'orca-account',
      'mobile',
      'plugins',
      'voice',
      'computer-use',
      'mobile-emulator',
      'servers',
      'ssh'
    ]) {
      expect(ids).not.toContain(hidden)
      expect(isSettingsSectionEnabled(hidden)).toBe(false)
    }
    expect(ids).toEqual(
      expect.arrayContaining([
        'accounts',
        'orchestration',
        'share-skills',
        'tasks',
        'integrations',
        'privacy'
      ])
    )
    const providers = sections.filter((section) => ['tasks', 'integrations'].includes(section.id))
    expect(JSON.stringify(providers)).toMatch(/jira/i)
    expect(JSON.stringify(providers)).not.toMatch(/linear/i)
    const diagnostics = sections.find((section) => section.id === 'privacy')
    expect(diagnostics?.title).toBe('Diagnostics')
    expect(JSON.stringify(diagnostics)).not.toMatch(/telemetry/i)
  })
})
