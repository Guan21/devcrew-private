import { expect, it, vi } from 'vitest'
vi.mock('./orca-runtime-create-terminal-dependencies', () => ({}))
import { claimTerminalPane } from './orca-runtime-create-terminal-pane-identity'

it('keeps the exact stable-pane claim until its idempotent release', () => {
  const release = vi.fn()
  const claimStablePaneCreate = vi.fn(() => release)
  const dispose = claimTerminalPane(
    { claimStablePaneCreate },
    { id: 'w', connectionId: null },
    'tab',
    'leaf'
  )
  expect(claimStablePaneCreate).toHaveBeenCalledWith({
    worktreeId: 'w',
    connectionId: null,
    tabId: 'tab',
    leafId: 'leaf'
  })
  expect(release).not.toHaveBeenCalled()
  dispose()
  dispose()
  expect(release).toHaveBeenCalledTimes(1)
})

it('does not retry a throwing release during finally cleanup', () => {
  const release = vi.fn(() => {
    throw new Error('release failed')
  })
  const dispose = claimTerminalPane(
    { claimStablePaneCreate: () => release },
    { id: 'w', connectionId: 'remote' },
    'tab',
    'leaf'
  )
  expect(() => dispose()).toThrow('release failed')
  expect(() => dispose()).not.toThrow()
  expect(release).toHaveBeenCalledTimes(1)
})

it('keeps controllers without pane claims supported', () => {
  const dispose = claimTerminalPane({}, { id: 'w', connectionId: null }, 'tab', 'leaf')
  expect(() => {
    dispose()
    dispose()
  }).not.toThrow()
})
