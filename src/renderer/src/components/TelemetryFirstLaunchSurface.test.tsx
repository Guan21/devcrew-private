import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { acknowledgeBanner, getConsentState, setOptIn, track } from '../lib/telemetry'
import { TelemetryFirstLaunchSurface } from './TelemetryFirstLaunchSurface'

vi.mock('../store', () => ({
  useAppStore: (select: (state: unknown) => unknown) =>
    select({
      settings: { telemetry: { existedBeforeTelemetryRelease: true, optedIn: null } },
      fetchSettings: vi.fn()
    })
}))
vi.mock('./FirstLaunchBanner', () => ({ FirstLaunchBanner: () => 'telemetry notice' }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('keeps the existing-user notice for builds with telemetry', () => {
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
  vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', false)
  expect(renderToStaticMarkup(React.createElement(TelemetryFirstLaunchSurface))).toContain(
    'telemetry notice'
  )
})

it('suppresses the banner and renderer IPC for upgraded DevCrew users', async () => {
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
  vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
  const call = vi.fn().mockResolvedValue({ effective: 'enabled' })
  vi.stubGlobal('window', {
    api: {
      telemetryTrack: call,
      telemetrySetOptIn: call,
      telemetryGetConsentState: call,
      telemetryAcknowledgeBanner: call
    }
  })
  expect(renderToStaticMarkup(React.createElement(TelemetryFirstLaunchSurface))).toBe('')
  track('app_opened', {})
  await setOptIn(true)
  await acknowledgeBanner()
  await expect(getConsentState()).resolves.toMatchObject({ effective: 'disabled' })
  expect(call).not.toHaveBeenCalled()
})
