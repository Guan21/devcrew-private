// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Landing from './Landing'

const landingMocks = vi.hoisted(() => ({
  state: {
    repos: [] as unknown[],
    openModal: vi.fn()
  }
}))

vi.mock('../store', () => ({
  useAppStore: (selector: (state: typeof landingMocks.state) => unknown) =>
    selector(landingMocks.state)
}))

vi.mock('./landing-preflight-runtime', () => ({
  useLandingPreflightRuntime: () => ({ preflightIssues: [] })
}))

vi.mock('@/hooks/useShortcutLabel', () => ({
  useShortcutKeyDetails: () => ({ keys: [], doubleTap: false })
}))

vi.mock('./ShortcutKeyCombo', () => ({
  ShortcutKeyCombo: () => <span data-shortcut-key-combo="true" />
}))

describe('Landing corporate branding', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    landingMocks.state.repos = []
    landingMocks.state.openModal.mockClear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    document.body.replaceChildren()
    delete globalThis.__ORCA_BUILD_PROFILE__
  })

  it.each(['default', 'corporate'] as const)(
    'uses text-only DevCrew branding without GitHub promotion in %s',
    async (profile) => {
      globalThis.__ORCA_BUILD_PROFILE__ = profile
      await act(async () => root.render(<Landing />))

      expect(container.querySelector('img')).toBeNull()
      expect(container.querySelector('h1')?.textContent).toBe('DevCrew')
      expect(container.textContent).not.toContain('ORCA')
      expect(container.textContent).not.toContain('Star on GitHub')
      expect(container.textContent).not.toContain('Open GitHub')
    }
  )
})
