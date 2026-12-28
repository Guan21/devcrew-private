import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { attachHarnessControl } from './ipc'

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>(),
  windows: new Map<unknown, unknown>(),
  app: {
    isPackaged: true,
    getVersion: () => '1.4.197-beta.6',
    on: vi.fn(),
    removeListener: vi.fn()
  },
  profile: vi.fn(() => 'personal'),
  prompt: vi.fn<(_: unknown, options: MessageBoxOptions) => Promise<{ response: number }>>(),
  snapshot: vi.fn(),
  queue: vi.fn(),
  revoke: vi.fn()
}))
vi.mock('electron', () => ({
  app: mocks.app,
  BrowserWindow: { fromWebContents: (contents: unknown) => mocks.windows.get(contents) },
  dialog: { showMessageBox: mocks.prompt },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<unknown>
    ) => {
      if (mocks.handlers.has(channel)) {
        throw new Error('duplicate handler')
      }
      mocks.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => mocks.handlers.delete(channel)
  }
}))
vi.mock('../../shared/corporate-build-profile', () => ({ getOrcaBuildProfile: mocks.profile }))
vi.mock('./control', () => ({
  harnessControl: { snapshot: mocks.snapshot, queue: mocks.queue, revoke: mocks.revoke }
}))

const target = {
  run: 'run_abc',
  worktree: 'identity:wt2:local:abc',
  maxParallel: 2,
  digest: 'a'.repeat(64)
}
const sessionId = '331c521a-d95e-43d6-a2ba-fad4c46639f9'
const revision = '9ed50faf-cc96-4cde-b9c3-9f6084e596d2'
const start = { type: 'start', target, sessionId, revision }
const status = { type: 'status', target }
const view = {
  appVersion: '1.4.197-beta.6',
  target,
  sessionId,
  revision,
  queued: null,
  phase: 'ready',
  executionDigest: 'e'.repeat(64),
  maxStarts: 3,
  maxMinutes: 5,
  maxUsdCents: 45
}
const cleanup: (() => void)[] = []
function fixture() {
  const frame = {
    url: pathToFileURL(join(__dirname, '../renderer/index.html')).href,
    processId: 1,
    routingId: 2,
    isDestroyed: () => false
  }
  const contents = Object.assign(new EventEmitter(), {
    id: 3,
    session: {},
    mainFrame: frame,
    isDestroyed: () => false,
    isLoadingMainFrame: () => false
  })
  const window = Object.assign(new EventEmitter(), {
    id: 4,
    webContents: contents,
    isDestroyed: () => false
  })
  mocks.windows.set(contents, window)
  const current = vi.fn(() => true)
  const quitting = vi.fn(() => false)
  cleanup.push(attachHarnessControl(window as unknown as BrowserWindow, current, quitting))
  const handle = mocks.handlers.get('harness:control')!
  const event = { sender: contents, senderFrame: frame }
  const invoke = (...args: unknown[]) => handle(event, ...args)
  const load = () => contents.emit('did-finish-load')
  return { invoke, handle, event, load, contents, frame, window, current, quitting }
}

beforeEach(() => {
  mocks.app.isPackaged = true
  mocks.profile.mockReturnValue('personal')
  mocks.snapshot.mockReturnValue(view)
  mocks.prompt.mockResolvedValue({ response: 1 })
  mocks.queue.mockReturnValue({ ...view, queued: 'start' })
})
afterEach(() => {
  vi.useRealTimers()
  for (const dispose of cleanup.splice(0)) {
    dispose()
  }
  expect(mocks.handlers.size).toBe(0)
  mocks.windows.clear()
  vi.resetAllMocks()
})

it('limits reads to the live packaged main frame and owning profile', async () => {
  const f = fixture()
  expect(await f.invoke(status)).toBeNull()
  f.load()
  expect(await f.invoke(status)).toEqual(view)
  expect(await f.handle({ ...f.event, senderFrame: { ...f.frame } }, status)).toBeNull()
  expect(await f.handle({ ...f.event, sender: {} }, status)).toBeNull()
  expect(await f.invoke(status, {})).toBeNull()
  expect(await f.invoke({ ...start, secret: 'x' })).toBeNull()
  expect(
    await f.invoke({ ...status, target: { ...target, worktree: 'identity:wt2:ssh:foreign' } })
  ).toBeNull()
  expect(mocks.snapshot).toHaveBeenCalledTimes(1)
  expect(mocks.prompt).not.toHaveBeenCalled()
})

it.each(['development', 'corporate', 'web', 'session', 'profile'])(
  'rejects %s access',
  async (reason) => {
    const f = fixture()
    f.load()
    if (reason === 'development') {
      mocks.app.isPackaged = false
    }
    if (reason === 'corporate') {
      mocks.profile.mockReturnValue('corporate')
    }
    if (reason === 'web') {
      f.frame.url = 'https://example.org/web-index.html'
    }
    if (reason === 'session') {
      f.contents.session = {}
    }
    if (reason === 'profile') {
      f.current.mockReturnValue(false)
    }
    expect(await f.invoke(start)).toBeNull()
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(mocks.queue).not.toHaveBeenCalled()
  }
)

it.each(['start', 'resume'])('requires explicit native approval to %s', async (type) => {
  const f = fixture()
  f.load()
  mocks.snapshot.mockReturnValue({ ...view, phase: type === 'start' ? 'ready' : 'resumable' })
  const input = { ...start, type }
  mocks.prompt.mockResolvedValueOnce({ response: 0 })
  expect(await f.invoke(input)).toBeNull()
  expect(mocks.queue).not.toHaveBeenCalled()
  await f.invoke(input)
  const prompt = mocks.prompt.mock.calls[0][1]
  expect(prompt).toMatchObject({ defaultId: 0, cancelId: 0 })
  for (const text of [
    target.run,
    target.worktree,
    target.digest,
    view.executionDigest,
    '45',
    '2',
    '5',
    '3'
  ]) {
    expect(prompt.detail).toContain(text)
  }
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(input, expect.any(Function))
  const valid = mocks.queue.mock.calls[0][1]
  expect(valid()).toBe(true)
  f.contents.emit('render-process-gone')
  expect(valid()).toBe(false)
  expect(mocks.revoke).toHaveBeenCalled()
})

it('names the reviewed Studio input and asks for design approval before development', async () => {
  const f = fixture()
  f.load()
  const bound = {
    ...target,
    maxParallel: 1,
    studioDigest: 'b'.repeat(64),
    studioReviewDigest: 'c'.repeat(64),
    studioPbiDigest: 'd'.repeat(64),
    studioModel: 'codex-model'
  }
  mocks.snapshot.mockReturnValue({
    ...view,
    target: bound,
    maxStarts: 1,
    phase: 'resumable',
    studioNext: 'develop'
  })
  mocks.prompt.mockResolvedValueOnce({ response: 0 })
  expect(await f.invoke({ ...start, type: 'resume', target: bound })).toBeNull()
  const prompt = mocks.prompt.mock.calls[0][1]
  expect(prompt.buttons?.[1]).toMatch(/Approve design/)
  for (const field of [bound.studioDigest, bound.studioPbiDigest, bound.studioModel, 'develop']) {
    expect(prompt.detail).toContain(field)
  }
  expect(mocks.queue).not.toHaveBeenCalled()
})
it('queues a matching pause only while running, without native launch consent', async () => {
  const f = fixture()
  f.load()
  const pause = { ...start, type: 'pause' }
  expect(await f.invoke(pause)).toBeNull()
  mocks.snapshot.mockReturnValue({ ...view, phase: 'running' })
  await f.invoke(pause)
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(pause, expect.any(Function))
  expect(mocks.prompt).not.toHaveBeenCalled()
})

it.each(['navigation', 'reload', 'frame', 'profile', 'revision', 'replacement', 'closed'])(
  'drops approval across %s',
  async (reason) => {
    const f = fixture()
    f.load()
    const pending = Promise.withResolvers<{ response: number }>()
    mocks.prompt.mockReturnValueOnce(pending.promise)
    const result = f.invoke(start)
    expect(await f.invoke(start)).toBeNull()
    expect(mocks.prompt).toHaveBeenCalledOnce()
    switch (reason) {
      case 'navigation':
        f.contents.emit('did-start-navigation', {}, '', false, true)
        break
      case 'reload':
        f.load()
        break
      case 'frame':
        f.contents.mainFrame = { ...f.frame }
        break
      case 'profile':
        f.current.mockReturnValue(false)
        break
      case 'revision':
        mocks.snapshot.mockReturnValue({ ...view, revision: sessionId })
        break
      case 'replacement':
        fixture().load()
        break
      case 'closed':
        f.window.emit('closed')
        break
    }
    pending.resolve({ response: 1 })
    expect(await result).toBeNull()
    expect(mocks.queue).not.toHaveBeenCalled()
  }
)

it('retires a native decision on quit even when the window remains and quit is vetoed', async () => {
  const f = fixture()
  f.load()
  const pending = Promise.withResolvers<{ response: number }>()
  mocks.prompt.mockReturnValueOnce(pending.promise)
  const result = f.invoke(start)
  const signal = mocks.prompt.mock.calls[0][1].signal
  const quit = mocks.app.on.mock.calls.find(([name]) => name === 'before-quit')?.[1]
  expect(quit).toBeTypeOf('function')
  f.quitting.mockReturnValue(true)
  quit()
  expect(signal?.aborted).toBe(true)
  expect(mocks.revoke).toHaveBeenCalled()
  expect(await f.invoke(status)).toBeNull()
  f.quitting.mockReturnValue(false)
  pending.resolve({ response: 1 })
  expect(await result).toBeNull()
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(await f.invoke(status)).toEqual(view)
  f.window.emit('closed')
  expect(mocks.app.removeListener).toHaveBeenCalledWith('before-quit', quit)
})
it('dismisses an unverified proposal and never revives its old confirmation', async () => {
  vi.useFakeTimers()
  const f = fixture()
  f.load()
  const pending = Promise.withResolvers<{ response: number }>()
  mocks.prompt.mockReturnValueOnce(pending.promise)
  const result = f.invoke(start)
  const signal = mocks.prompt.mock.calls[0][1].signal
  mocks.snapshot.mockReturnValue(null)
  await vi.advanceTimersByTimeAsync(1100)
  expect(signal?.aborted).toBe(true)
  mocks.snapshot.mockReturnValue(view)
  pending.resolve({ response: 1 })
  expect(await result).toBeNull()
  expect(mocks.queue).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})
it('fails closed on stale or unavailable sessions and never forwards a private error', async () => {
  const f = fixture()
  f.load()
  expect(await f.invoke({ ...start, revision: sessionId })).toBeNull()
  expect(await f.invoke({ ...start, sessionId: revision })).toBeNull()
  mocks.snapshot.mockReturnValueOnce({ ...view, queued: 'start' }).mockReturnValueOnce(null)
  expect(await f.invoke(start)).toBeNull()
  expect(await f.invoke(start)).toBeNull()
  expect(mocks.prompt).not.toHaveBeenCalled()
  mocks.prompt.mockRejectedValueOnce(new Error('private'))
  expect(await f.invoke(start)).toBeNull()
  expect(mocks.queue).not.toHaveBeenCalled()
})
