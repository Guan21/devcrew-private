import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  on: vi.fn(),
  removeListener: vi.fn(),
  profile: vi.fn(() => 'default')
}))
vi.mock('electron', () => ({ ipcRenderer: mocks }))
vi.mock('../../shared/corporate-build-profile', () => ({ getOrcaBuildProfile: mocks.profile }))
import { sessionNativeExecutionApi } from './session-native-execution-bridge'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.profile.mockReturnValue('default')
})
it('forwards selectors only and removes the exact invalidation listener', async () => {
  await sessionNativeExecutionApi.readAttempt!({
    projectId: 'p',
    workspaceId: 'w',
    attemptId: 'a',
    result: 'forged'
  } as never)
  await sessionNativeExecutionApi.enabled()
  await sessionNativeExecutionApi.authorize({ projectId: 'p', workspaceId: 'w' })
  await sessionNativeExecutionApi.prepare({ projectId: 'p', workspaceId: 'w' })
  await sessionNativeExecutionApi.submit({ operationRef: 'operation' })
  await sessionNativeExecutionApi.read({ projectId: 'p' })
  await sessionNativeExecutionApi.revoke()
  expect(mocks.invoke.mock.calls).toEqual([
    ['isolated-native:read-attempt', { projectId: 'p', workspaceId: 'w', attemptId: 'a' }],
    ['isolated-native:enabled'],
    ['isolated-native:authorize', { projectId: 'p', workspaceId: 'w' }],
    ['isolated-native:prepare', { projectId: 'p', workspaceId: 'w' }],
    ['isolated-native:submit', { operationRef: 'operation' }],
    ['isolated-native:read', { projectId: 'p' }],
    ['isolated-native:revoke']
  ])
  const listener = vi.fn()
  const unsubscribe = sessionNativeExecutionApi.onInvalidated(listener)
  mocks.on.mock.calls[0][1]()
  expect(listener).toHaveBeenCalledOnce()
  unsubscribe()
  expect(mocks.removeListener).toHaveBeenCalledWith(
    'isolated-native:invalidated',
    mocks.on.mock.calls[0][1]
  )
})
it('does not cross IPC in a Corporate build', async () => {
  mocks.profile.mockReturnValue('corporate')
  expect(
    await sessionNativeExecutionApi.readAttempt!({
      projectId: 'p',
      workspaceId: 'w',
      attemptId: 'a'
    })
  ).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(await sessionNativeExecutionApi.enabled()).toBe(false)
  expect(await sessionNativeExecutionApi.authorize({ projectId: 'p', workspaceId: 'w' })).toEqual({
    availability: 'NOT_PROVEN'
  })
  expect(await sessionNativeExecutionApi.read({ projectId: 'p' })).toEqual({
    availability: 'NOT_PROVEN'
  })
  expect(await sessionNativeExecutionApi.prepare({ projectId: 'p', workspaceId: 'w' })).toEqual({
    availability: 'NOT_PROVEN',
    state: 'BLOCKED'
  })
  expect(await sessionNativeExecutionApi.submit({ operationRef: 'operation' })).toEqual({
    availability: 'NOT_PROVEN',
    state: 'BLOCKED'
  })
  await sessionNativeExecutionApi.revoke()
  sessionNativeExecutionApi.onInvalidated(() => {})()
  expect(mocks.invoke).not.toHaveBeenCalled()
  expect(mocks.on).not.toHaveBeenCalled()
})
