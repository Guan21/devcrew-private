import { afterEach, expect, it, vi } from 'vitest'
afterEach(() => {
  vi.unstubAllGlobals()
})
it('does not register removed RPC families on the DevCrew desktop', async () => {
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
  vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
  const { ALL_RPC_METHODS } = await import('./methods')
  const names = ALL_RPC_METHODS.map((method) => method.name.split('.')[0])
  for (const removed of ['linear', 'computer', 'emulator', 'pairing', 'plugins', 'ssh', 'speech']) {
    expect(names).not.toContain(removed)
  }
  expect(names).toEqual(expect.arrayContaining(['jira', 'nativeChat', 'skills', 'accounts']))
}, 60000)
