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
  pending: vi.fn(),
  requestRetry: vi.fn(),
  onPendingChange: vi.fn(),
  unsubscribe: vi.fn(),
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
  harnessControl: {
    snapshot: mocks.snapshot,
    queue: mocks.queue,
    revoke: mocks.revoke,
    pending: mocks.pending,
    requestRetry: mocks.requestRetry,
    onPendingChange: mocks.onPendingChange
  }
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
    send: vi.fn(),
    isDestroyed: () => false,
    isLoadingMainFrame: (): boolean => false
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
  mocks.onPendingChange.mockReturnValue(mocks.unsubscribe)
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

it('waits for the packaged main frame to stop loading before announcing its approvals', async () => {
  const f = fixture()
  let loading = true
  f.contents.isLoadingMainFrame = () => loading
  mocks.pending.mockReturnValue([])
  f.load()
  mocks.onPendingChange.mock.calls[0][0]()
  expect(await f.invoke({ type: 'pending' })).toBeNull()
  expect(mocks.pending).not.toHaveBeenCalled()
  expect(f.contents.send).not.toHaveBeenCalled()
  loading = false
  f.contents.emit('did-stop-loading')
  expect(f.contents.send).toHaveBeenCalledExactlyOnceWith('harness:pending-changed')
  expect(await f.invoke({ type: 'pending' })).toEqual([])
  expect(await f.invoke(status)).toEqual(view)
  expect(mocks.revoke).not.toHaveBeenCalled()
  expect(mocks.prompt).not.toHaveBeenCalled()
  expect(mocks.queue).not.toHaveBeenCalled()
})

it.each(['navigation', 'crash', 'replacement', 'quit', 'wrong document', 'context loss'])(
  'does not activate a delayed document after %s',
  async (reason) => {
    const f = fixture()
    f.contents.isLoadingMainFrame = () => true
    f.load()
    if (reason === 'navigation') {
      f.contents.emit('did-start-navigation', {}, '', false, true)
    } else if (reason === 'crash') {
      f.contents.emit('render-process-gone')
    } else if (reason === 'replacement') {
      f.contents.mainFrame = { ...f.frame }
      f.event.senderFrame = f.contents.mainFrame
    } else if (reason === 'quit') {
      mocks.app.on.mock.calls.find(([name]) => name === 'before-quit')![1]()
    } else if (reason === 'wrong document') {
      f.frame.url = 'https://example.org/web-index.html'
    } else {
      f.current.mockReturnValue(false)
    }
    f.contents.isLoadingMainFrame = () => false
    f.contents.emit('did-stop-loading')
    expect(await f.invoke(status)).toBeNull()
    expect(f.contents.send).not.toHaveBeenCalled()
    expect(mocks.snapshot).not.toHaveBeenCalled()
    expect(mocks.prompt).not.toHaveBeenCalled()
    expect(mocks.queue).not.toHaveBeenCalled()
  }
)

it('notifies only the current document without sending a plan or approving anything', async () => {
  const f = fixture()
  const notify = mocks.onPendingChange.mock.calls[0]?.[0]
  expect(notify).toBeTypeOf('function')
  notify()
  expect(f.contents.send).not.toHaveBeenCalled()
  f.load()
  f.contents.send.mockClear()
  notify()
  expect(f.contents.send).toHaveBeenCalledExactlyOnceWith('harness:pending-changed')
  f.contents.emit('did-start-navigation', {}, '', false, true)
  notify()
  expect(f.contents.send).toHaveBeenCalledTimes(1)
  f.window.emit('closed')
  expect(mocks.unsubscribe).toHaveBeenCalledOnce()
  expect(mocks.prompt).not.toHaveBeenCalled()
  expect(mocks.queue).not.toHaveBeenCalled()
})

it('discovers approvals only from the verified owner and only renews the waiting window', async () => {
  const f = fixture()
  const pending = { type: 'pending' }
  const retry = { type: 'requestRetry', input: { target, sessionId, revision } }
  mocks.pending.mockReturnValue([{ view: { ...view, appVersion: undefined }, manifest: '{}' }])
  mocks.requestRetry.mockReturnValue(true)
  expect(await f.invoke(pending)).toBeNull()
  f.load()
  expect(await f.handle({ ...f.event, senderFrame: { ...f.frame } }, pending)).toBeNull()
  expect(await f.invoke({ ...pending, target })).toBeNull()
  expect(mocks.pending).not.toHaveBeenCalled()
  expect(await f.invoke(pending)).toEqual([{ view, manifest: '{}' }])
  expect(await f.invoke({ ...retry, input: { ...retry.input, approved: true } })).toBeNull()
  expect(mocks.requestRetry).not.toHaveBeenCalled()
  expect(await f.invoke(retry)).toBe(true)
  const valid = mocks.requestRetry.mock.calls[0][1]
  expect(valid()).toBe(true)
  f.load()
  expect(valid()).toBe(false)
  expect(mocks.prompt).not.toHaveBeenCalled()
  expect(mocks.queue).not.toHaveBeenCalled()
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
    expect(await f.invoke({ type: 'pending' })).toBeNull()
    expect(
      await f.invoke({ type: 'requestRetry', input: { sessionId, revision, target } })
    ).toBeNull()
    expect(mocks.pending).not.toHaveBeenCalled()
    expect(mocks.requestRetry).not.toHaveBeenCalled()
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
