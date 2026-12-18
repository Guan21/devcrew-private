// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LocalWorktreePicker } from './LocalWorktreePicker'
import { localWorktreeOptions } from './local-worktree-options'

const identity = { key: 'wt2:local:qa', executionHostId: 'local', instanceId: 'qa' }
const tree = {
  id: 'repo::/qa',
  path: '/qa',
  displayName: 'QA',
  head: 'abc',
  hostId: 'local',
  instanceId: 'qa',
  identity,
  isMainWorktree: false,
  isBare: false
}
const call = vi.fn()
const pick = vi.fn()
let root: Root
let container: HTMLDivElement
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  vi.stubGlobal('api', { runtime: { call } })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
async function open() {
  const trigger = container.querySelector('button')!
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  })
}
it('excludes remote, folder, obsolete, ambiguous and malformed workspaces', () => {
  const unsuitable = [
    { hostId: 'ssh:srv' },
    { runtimeOwnerEnvironmentId: 'pair' },
    { hostId: undefined },
    { isBare: true },
    { isMainWorktree: true },
    { head: '' },
    { isArchived: true },
    { prunable: true },
    { id: 'repo::/qa::workspace:child' },
    { instanceId: 'old' },
    { identity: undefined },
    { identity: { ...identity, executionHostId: 'ssh:srv' } },
    { identity: { ...identity, key: 'wt2:local:other' } },
    { identity: { ...identity, key: 'wt2:local:x;id', instanceId: 'x;id' }, instanceId: 'x;id' }
  ]
  for (const patch of unsuitable) {
    expect(localWorktreeOptions([{ ...tree, ...patch }])).toEqual([])
  }
  expect(localWorktreeOptions([null, tree, { ...tree, id: 'another' }])).toEqual([])
  expect(
    localWorktreeOptions([tree, { ...tree, hostId: 'runtime:elsewhere' }]).map((t) => t.selector)
  ).toEqual(['identity:wt2:local:qa'])
})
it('only requests local suggestions on open, and picks only a deliberate choice', async () => {
  call.mockResolvedValue({
    ok: true,
    result: { worktrees: [tree], totalCount: 1, truncated: false }
  })
  act(() => root.render(<LocalWorktreePicker onPick={pick} />))
  expect(call).not.toHaveBeenCalled()
  await open()
  expect(call).toHaveBeenCalledExactlyOnceWith({ method: 'worktree.list', params: { limit: 100 } })
  expect(pick).not.toHaveBeenCalled()
  const option = document.querySelector<HTMLElement>('[role="option"]')!
  expect(option.textContent).toContain('/qa')
  await act(async () => {
    option.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
  expect(pick).toHaveBeenCalledExactlyOnceWith('identity:wt2:local:qa')
})
it('never echoes private transport errors or fills the field on failure', async () => {
  call.mockRejectedValue(new Error('PRIVATE_MARKER'))
  act(() => root.render(<LocalWorktreePicker onPick={pick} />))
  await open()
  expect(document.body.textContent).not.toContain('PRIVATE_MARKER')
  expect(pick).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Enter the identity manually')
})
it('drops late results after the picker closes and is reopened', async () => {
  const prior = Promise.withResolvers<unknown>()
  call
    .mockReturnValueOnce(prior.promise)
    .mockResolvedValueOnce({ ok: true, result: { worktrees: [], truncated: true } })
  act(() => root.render(<LocalWorktreePicker onPick={pick} />))
  await open()
  await act(async () => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  await open()
  await act(async () =>
    prior.resolve({ ok: true, result: { worktrees: [tree], truncated: false } })
  )
  expect(call).toHaveBeenCalledTimes(2)
  expect(document.body.textContent).toContain('Partial list')
  expect(document.querySelector('[role="option"]')).toBeNull()
  expect(pick).not.toHaveBeenCalled()
})
it('does not enumerate the local runtime for paired web clients', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  act(() => root.render(<LocalWorktreePicker onPick={pick} />))
  expect(container.querySelector('button')).toBeNull()
  expect(call).not.toHaveBeenCalled()
})
