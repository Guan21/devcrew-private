import { expect, it, vi } from 'vitest'
import { createSessionNativeMainHandlers } from './session-native-main-handlers'

function fixture() {
  let epoch: object | null = {}
  let accepted = true
  const source = {
    authorize: vi.fn(async () => true),
    revoke: vi.fn(),
    current: (workspaceId: string) => (workspaceId === 'w' ? { projectId: 'p' } : null)
  }
  const operations = {
    canAuthorize: vi.fn(() => true),
    prepare: vi.fn(async () => ({ availability: 'NOT_PROVEN', state: 'PREPARED' })),
    submit: vi.fn(async () => ({ availability: 'NOT_PROVEN', state: 'BLOCKED' })),
    read: vi.fn(() => ({ availability: 'NOT_PROVEN' })),
    revoke: vi.fn()
  }
  const handlers = createSessionNativeMainHandlers({
    enabled: () => accepted,
    document: { current: () => epoch },
    source,
    operations,
    readAttempt: (scope) =>
      scope.projectId === 'p' && scope.workspaceId === 'w'
        ? { availability: 'NOT_PROVEN', reason: scope.attemptId }
        : { availability: 'NOT_PROVEN', reason: 'AUTHORIZATION_REQUIRED' }
  })
  return {
    handlers,
    source,
    operations,
    replace: () => {
      epoch = {}
    },
    reject: () => {
      accepted = false
    }
  }
}
const event = {} as Electron.IpcMainInvokeEvent
it('reads only an explicit attempt selector from an accepted document', () => {
  const f = fixture()
  expect(
    f.handlers.readAttempt(event, { projectId: 'p', workspaceId: 'w', attemptId: 'old-attempt' })
  ).toEqual({ availability: 'NOT_PROVEN', reason: 'old-attempt' })
  for (const value of [
    { projectId: 'p', workspaceId: 'w' },
    { projectId: 'p', workspaceId: 'w', attemptId: 'a', result: 'forged' },
    { projectId: 'p', workspaceId: 'w', attemptId: '' }
  ]) {
    expect(f.handlers.readAttempt(event, value).availability).toBe('NOT_PROVEN')
  }
  f.reject()
  expect(
    f.handlers.readAttempt(event, { projectId: 'p', workspaceId: 'w', attemptId: 'a' })
  ).toMatchObject({ availability: 'NOT_PROVEN', reason: 'AUTHORIZATION_REQUIRED' })
})
it('rejects unknown fields, empty identities and foreign documents before side effects', async () => {
  const f = fixture()
  for (const scope of [
    { projectId: 'p', workspaceId: 'w', prompt: 'x' },
    { projectId: '', workspaceId: 'w' },
    ['p', 'w']
  ]) {
    await f.handlers.prepare(event, scope)
    await f.handlers.authorize(event, scope)
  }
  await f.handlers.submit(event, { operationRef: 'ref', prompt: 'x' })
  f.reject()
  await f.handlers.prepare(event, { projectId: 'p', workspaceId: 'w' })
  await f.handlers.submit(event, { operationRef: 'ref' })
  expect(f.source.authorize).not.toHaveBeenCalled()
  expect(f.operations.prepare).not.toHaveBeenCalled()
  expect(f.operations.submit).not.toHaveBeenCalled()
})
it('holds authorize single-flight and never revokes a replacement on an old completion', async () => {
  const f = fixture()
  let finish!: () => void
  f.source.authorize.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(true)
      })
  )
  const pending = f.handlers.authorize(event, { projectId: 'p', workspaceId: 'w' })
  await f.handlers.authorize(event, { projectId: 'p', workspaceId: 'w' })
  expect(f.source.authorize).toHaveBeenCalledOnce()
  f.replace()
  finish()
  expect(await pending).toEqual({ availability: 'NOT_PROVEN' })
  expect(f.source.revoke).not.toHaveBeenCalled()
})
it('allows pending revoke and rejects the original asynchronous prepare result', async () => {
  const f = fixture()
  let finish!: () => void
  f.operations.prepare.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ availability: 'NOT_PROVEN', state: 'PREPARED' })
      })
  )
  const pending = f.handlers.prepare(event, { projectId: 'p', workspaceId: 'w' })
  f.handlers.revoke(event)
  finish()
  expect(await pending).toEqual({ availability: 'NOT_PROVEN', state: 'REVOKED' })
  expect(f.operations.revoke).toHaveBeenCalledOnce()
  expect(f.source.revoke).toHaveBeenCalledOnce()
})
it('routes only selectors and operation references to Main operations', async () => {
  const f = fixture()
  await f.handlers.prepare(event, { projectId: 'p', workspaceId: 'w' })
  await f.handlers.submit(event, { operationRef: 'ref' })
  expect(f.operations.prepare).toHaveBeenCalledExactlyOnceWith({ projectId: 'p', workspaceId: 'w' })
  expect(f.operations.submit).toHaveBeenCalledExactlyOnceWith('ref')
})
