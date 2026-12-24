// @vitest-environment happy-dom

import { renderToStaticMarkup } from 'react-dom/server'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GeneralSupportSection } from './GeneralSupportSection'
import { getGeneralSupportSearchEntries } from './general-support-search'

vi.mock('@/store', () => ({
  useAppStore: (select: (state: { settingsSearchQuery: string }) => unknown) =>
    select({ settingsSearchQuery: '' })
}))

describe('GeneralSupportSection profile gating', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    delete globalThis.__ORCA_BUILD_PROFILE__
  })

  it('keeps the upstream support prompt visible in the default build', () => {
    const html = renderToStaticMarkup(<GeneralSupportSection hasPrecedingSections={false} />)

    expect(html).toContain('Support DevCrew')
    expect(getGeneralSupportSearchEntries()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'Star DevCrew on GitHub'
        })
      ])
    )
  })

  it('only opens the DevCrew project on click without checking or changing stars', async () => {
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
    vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
    const openUrl = vi.fn().mockResolvedValue(undefined)
    const checkOrcaStarred = vi.fn().mockResolvedValue(false)
    const starOrca = vi.fn()
    vi.stubGlobal('api', { shell: { openUrl }, gh: { checkOrcaStarred, starOrca } })
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(<GeneralSupportSection hasPrecedingSections={false} />)
      })
      expect(getGeneralSupportSearchEntries()).toMatchObject([
        { title: 'Star DevCrew on GitHub', description: 'Open GitHub' }
      ])
      const button = container.querySelector('button')
      expect(button?.textContent).toContain('Open GitHub')
      expect(openUrl).not.toHaveBeenCalled()
      await act(async () => button?.click())
      expect(openUrl).toHaveBeenCalledExactlyOnceWith('https://github.com/Guan21/devcrew-private')
      expect(checkOrcaStarred).not.toHaveBeenCalled()
      expect(starOrca).not.toHaveBeenCalled()
    } finally {
      act(() => root.unmount())
    }
  })

  it('hides the upstream support prompt and search entry in corporate builds', () => {
    globalThis.__ORCA_BUILD_PROFILE__ = 'corporate'

    const html = renderToStaticMarkup(<GeneralSupportSection hasPrecedingSections={false} />)

    expect(html).toBe('')
    expect(getGeneralSupportSearchEntries()).toEqual([])
  })
})
