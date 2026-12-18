import { expect, it, vi } from 'vitest'
import { createSessionNativeMainHandlers } from './session-native-main-handlers'

function fixture() {
  const listWorkspaces = vi.fn(() => [{ id: 'w', label: 'My project' }])
  const listAttempts = vi.fn(() => [])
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
    listWorkspaces,
    listAttempts,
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
    listWorkspaces,
    listAttempts,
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
    { projectId: 'p', workspaceId: 'w', launch: 'forged' },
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

it('accepts only a bounded optional task prompt on prepare', async () => {
  const f = fixture()
  for (const prompt of ['', ' ', 'x'.repeat(8001), 12, 'bad\0prompt']) {
    await f.handlers.prepare(event, { projectId: 'p', workspaceId: 'w', prompt })
  }
  expect(f.operations.prepare).not.toHaveBeenCalled()
  await f.handlers.prepare(event, { projectId: 'p', workspaceId: 'w', prompt: 'Read README' })
  expect(f.operations.prepare).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    workspaceId: 'w',
    prompt: 'Read README'
  })
})

it('lists workspace choices only for the accepted document and explicit project selector', () => {
  const f = fixture()
  expect(f.handlers.workspaces(event, { projectId: 'p' })).toEqual([
    { id: 'w', label: 'My project' }
  ])
  expect(f.listWorkspaces).toHaveBeenCalledExactlyOnceWith('p')
  for (const scope of [{ projectId: '' }, { projectId: 'p', workspaceId: 'w' }]) {
    expect(f.handlers.workspaces(event, scope)).toEqual([])
  }
  f.reject()
  expect(f.handlers.workspaces(event, { projectId: 'p' })).toEqual([])
  expect(f.listWorkspaces).toHaveBeenCalledOnce()
  expect(f.source.authorize).not.toHaveBeenCalled()
})

it('requires a current same-project grant to list saved attempt choices', () => {
  const f = fixture()
  f.handlers.listAttempts(event, { projectId: 'p', workspaceId: 'w' })
  expect(f.listAttempts).toHaveBeenCalledExactlyOnceWith({ projectId: 'p', workspaceId: 'w' })
  for (const scope of [
    { projectId: 'other', workspaceId: 'w' },
    { projectId: 'p', workspaceId: 'foreign' },
    { projectId: 'p', workspaceId: 'w', attemptId: 'forged' }
  ]) {
    expect(f.handlers.listAttempts(event, scope)).toEqual([])
  }
  f.reject()
  expect(f.handlers.listAttempts(event, { projectId: 'p', workspaceId: 'w' })).toEqual([])
  expect(f.listAttempts).toHaveBeenCalledOnce()
})
