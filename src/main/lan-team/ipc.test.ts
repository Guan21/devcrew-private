import { generateKeyPairSync } from 'node:crypto'
import { createInvite } from './protocol'
import { EventEmitter } from 'node:events'
import type { BrowserWindow, MessageBoxOptions } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { LAN_TEAM_CHANNEL, type LanCommand, type LanState } from '../../shared/lan-team'
import { MainProjectSourceBootstrap } from '../github/project-source-main-bootstrap'
import * as tunnel from './vpn-binding'

const electron = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => Promise<LanState>>(),
  windows: new Map<unknown, unknown>(),
  app: { isPackaged: true },
  confirm: vi.fn<(_: unknown, options: MessageBoxOptions) => Promise<{ response: number }>>()
}))
vi.mock('electron', () => ({
  app: electron.app,
  BrowserWindow: { fromWebContents: (contents: unknown) => electron.windows.get(contents) },
  dialog: { showMessageBox: electron.confirm },
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: unknown, ...args: unknown[]) => Promise<LanState>
    ) => {
      if (electron.handlers.has(channel)) {
        throw new Error('Duplicate IPC handler')
      }
      electron.handlers.set(channel, handler)
    },
    removeHandler: (channel: string) => electron.handlers.delete(channel)
  }
}))

const url = 'file:///app/renderer/index.html'
const id = 'ab'.repeat(12)
const offer = {
  address: '192.168.1.8',
  port: 43001,
  name: 'Alpha',
  teamId: 'e2ca8334-865c-4f91-83ea-11dedb35712c',
  hostKey: `${'K'.repeat(43)}=`
}
const secret = 'b'.repeat(48)
const invite = `DCT1.${Buffer.from(
  JSON.stringify({ offer, secret, expiresAt: Date.now() + 120000 })
).toString('base64url')}`
const join = { type: 'join', deviceName: 'Laptop', invite, found: offer } as const
const publish = {
  type: 'publish',
  taskId: 'Task-17',
  action: 'review.completed',
  reviewId: 'Review-9'
} as const
const status = { type: 'status' } as const
const state: LanState = { mode: 'idle', addresses: [] }
const cleanups: (() => void)[] = []

function controller() {
  return {
    command: vi.fn(async (_input: LanCommand): Promise<LanState> => state),
    restore: vi.fn(async () => {}),
    close: vi.fn(async () => {})
  }
}

function fixture() {
  const frame = { url, processId: 1, routingId: 2, isDestroyed: () => false }
  const contents = Object.assign(new EventEmitter(), {
    id: 3,
    session: {},
    mainFrame: frame,
    isDestroyed: () => false,
    isLoadingMainFrame: vi.fn(() => false)
  })
  const window = Object.assign(new EventEmitter(), {
    id: 4,
    webContents: contents,
    isDestroyed: () => false
  })
  electron.windows.set(contents, window)
  const first = controller(),
    second = controller()
  const profile = vi.fn<() => 'personal' | 'corporate' | 'development'>(() => 'personal')
  const enabled = vi.fn(() => true)
  const create = vi.fn(() => second).mockReturnValueOnce(first)
  const identity = vi.fn(() => 'profile-a')
  const bootstrap = new MainProjectSourceBootstrap({
    currentAppProfile: profile,
    expectedDocumentUrl: url,
    currentProfileIdentity: identity,
    catalog: { subscribe: () => () => {}, invalidate: vi.fn() } as never,
    lanTeam: { enabled, create }
  })
  expect(bootstrap.attachMainWindow(window as unknown as BrowserWindow)).toBe(true)
  const dispose = () => bootstrap.dispose()
  cleanups.push(dispose)
  const handle = electron.handlers.get(LAN_TEAM_CHANNEL)!
  const invoke = (...args: unknown[]) =>
    handle({ sender: contents, senderFrame: contents.mainFrame }, ...args)
  const finish = async () => {
    contents.emit('did-finish-load')
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  const navigate = () => contents.emit('did-start-navigation', {}, url, false, true)
  return {
    contents,
    window,
    frame,
    first,
    second,
    profile,
    identity,
    enabled,
    create,
    dispose,
    handle,
    invoke,
    finish,
    navigate
  }
}

afterEach(() => {
  for (const dispose of cleanups.splice(0)) {
    dispose()
  }
  electron.windows.clear()
  electron.app.isPackaged = true
  electron.confirm.mockReset()
  expect(electron.handlers.size).toBe(0)
})

it('rejects a VPN adapter change while the native approval is pending', async () => {
  const f = fixture()
  await f.finish()
  const address = '10.203.1.1'
  const adapter = vi.spyOn(tunnel, 'vpnInterfaces')
  try {
    const command = { type: 'host', name: 'Studio', address, vpn: true } as const
    adapter
      .mockReturnValueOnce({})
      .mockReturnValueOnce({ [address]: 'wg0' })
      .mockReturnValue({ [address]: 'wg1' })
    expect((await f.invoke(command)).error).toBe('network')
    expect(electron.confirm).not.toHaveBeenCalled()
    electron.confirm.mockResolvedValue({ response: 1 })
    expect((await f.invoke(command)).error).toBe('denied')
    expect(electron.confirm.mock.calls[0][1].detail).toContain('Adapter: wg0')
    expect(f.first.command).not.toHaveBeenCalled()
    await f.invoke(command)
    expect(f.first.command).toHaveBeenCalledExactlyOnceWith(command)
  } finally {
    adapter.mockRestore()
  }
})

it('restores once after the pinned document has fully loaded and polls without prompting', async () => {
  const f = fixture()
  expect((await f.invoke(status)).error).toBe('denied')
  f.contents.isLoadingMainFrame.mockReturnValue(true)
  await f.finish()
  expect(f.create).not.toHaveBeenCalled()
  f.contents.isLoadingMainFrame.mockReturnValue(false)
  f.contents.emit('did-stop-loading')
  await f.finish()
  expect(await f.invoke(status)).toEqual(state)
  expect(f.first.restore).toHaveBeenCalledOnce()
  expect(f.create).toHaveBeenCalledOnce()
  expect(electron.confirm).not.toHaveBeenCalled()
})

it('refuses commands during restore and rechecks the profile before reload', async () => {
  const f = fixture()
  const pending = Promise.withResolvers<void>()
  f.first.restore.mockReturnValue(pending.promise)
  await f.finish()
  expect((await f.invoke(publish)).error).toBe('busy')
  expect(electron.confirm).not.toHaveBeenCalled()
  f.identity.mockReturnValue('profile-b')
  pending.resolve()
  await vi.waitFor(() => expect(f.first.close).toHaveBeenCalledOnce())
  f.navigate()
  await f.finish()
  expect(f.create).toHaveBeenCalledOnce()
  expect(f.first.command).not.toHaveBeenCalled()
})

it.each(['development', 'corporate', 'unpackaged', 'serve', 'wrong-url', 'other-session'])(
  'keeps %s inactive',
  async (kind) => {
    const f = fixture()
    if (kind === 'development' || kind === 'corporate') {
      f.profile.mockReturnValue(kind)
    }
    if (kind === 'unpackaged') {
      electron.app.isPackaged = false
    }
    if (kind === 'serve') {
      f.enabled.mockReturnValue(false)
    }
    if (kind === 'wrong-url') {
      f.frame.url = 'file:///other.html'
    }
    if (kind === 'other-session') {
      f.contents.session = {}
    }
    await f.finish()
    expect((await f.invoke(status)).error).toBe('denied')
    expect(f.create).not.toHaveBeenCalled()
  }
)

it('rejects subframes, unrelated windows, extra fields and malformed invitations before consent', async () => {
  const f = fixture()
  await f.finish()
  expect((await f.handle({ sender: f.contents, senderFrame: { ...f.frame } }, publish)).error).toBe(
    'denied'
  )
  expect((await f.handle({ sender: {}, senderFrame: f.frame }, publish)).error).toBe('denied')
  for (const args of [
    [],
    [publish, 1],
    [{ ...publish, file: 'a.txt' }],
    [{ ...join, found: { ...offer, port: 45000 } }],
    [{ ...join, invite: `DCT1.${'a'.repeat(40)}` }]
  ]) {
    expect((await f.invoke(...args)).error).toBe('invalid')
  }
  expect(electron.confirm).not.toHaveBeenCalled()
  expect(f.first.command).not.toHaveBeenCalled()
})

it('requires a new native confirmation for each mutation and discovery and hides invitation secrets', async () => {
  const f = fixture()
  await f.finish()
  electron.confirm.mockResolvedValue({ response: 0 })
  const actions: LanCommand[] = [
    { type: 'host', name: offer.name, address: offer.address },
    join,
    { type: 'discover' },
    { type: 'invite' },
    { type: 'approve', id, role: 'member' },
    { type: 'reject', id },
    { type: 'role', id, role: 'tech-lead' },
    { type: 'remove', id },
    { type: 'stop' },
    { type: 'resume' },
    { type: 'stop', teamId: offer.teamId },
    { type: 'resume', teamId: offer.teamId },
    { type: 'leave', teamId: offer.teamId },
    { type: 'park', teamId: offer.teamId },
    { type: 'select', teamId: offer.teamId },
    { type: 'leave' },
    publish
  ]
  for (const action of actions) {
    expect((await f.invoke(action)).error).toBe('denied')
    const [parent, options] = electron.confirm.mock.calls.at(-1)!
    expect(parent).toBe(f.window)
    expect(options).toMatchObject({ cancelId: 0, defaultId: 0 })
    if (action.type === 'join') {
      expect(options.detail).toContain(offer.address)
      expect(options.detail).toContain(offer.hostKey.slice(0, 12))
      for (const word of [secret, invite, offer.hostKey]) {
        expect(options.detail).not.toContain(word)
      }
    }
    if ('teamId' in action && action.teamId) {
      expect(options.detail).toContain(action.teamId)
    }
    if (action.type === 'publish') {
      for (const word of [publish.taskId, publish.action, publish.reviewId, 'No files']) {
        expect(options.detail).toContain(word)
      }
    }
  }
  expect(electron.confirm).toHaveBeenCalledTimes(actions.length)
  expect(f.first.command).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValue({ response: 1 })
  expect(await f.invoke(publish)).toEqual(state)
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith(publish)
})

it('aborts a pending prompt, drains the old controller and rejects stale frames on reload', async () => {
  const f = fixture()
  const prompt = Promise.withResolvers<{ response: number }>()
  const closed = Promise.withResolvers<void>()
  f.first.close.mockReturnValue(closed.promise)
  electron.confirm.mockReturnValue(prompt.promise)
  await f.finish()
  const pending = f.invoke(publish)
  await vi.waitFor(() => expect(electron.confirm).toHaveBeenCalled())
  expect((await f.invoke(publish)).error).toBe('busy')
  f.navigate()
  expect(electron.confirm.mock.calls[0]![1].signal?.aborted).toBe(true)
  f.contents.mainFrame = { ...f.frame, routingId: 3 }
  await f.finish()
  prompt.resolve({ response: 1 })
  expect((await pending).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalled()
  expect(f.second.restore).not.toHaveBeenCalled()
  closed.resolve()
  await vi.waitFor(() => expect(f.second.restore).toHaveBeenCalledOnce())
  expect(await f.invoke(status)).toEqual(state)
  expect(f.second.restore).toHaveBeenCalledOnce()
  expect((await f.handle({ sender: f.contents, senderFrame: f.frame }, status)).error).toBe(
    'denied'
  )
})

it('keeps hash navigation but retires an unexpected same-document URL', async () => {
  const f = fixture()
  await f.finish()
  f.frame.url = `${url}#map`
  f.contents.emit('did-navigate-in-page')
  expect(await f.invoke(status)).toEqual(state)
  f.frame.url = 'file:///other.html'
  f.contents.emit('did-navigate-in-page')
  expect(f.first.close).toHaveBeenCalledOnce()
})
it.each(['profile', 'destroyed', 'closed', 'render-process-gone', 'dispose'])(
  'withholds a pending response after %s retirement',
  async (kind) => {
    const f = fixture()
    const pending = Promise.withResolvers<LanState>()
    f.first.command.mockReturnValue(pending.promise)
    await f.finish()
    const reply = f.invoke(status)
    await vi.waitFor(() => expect(f.first.command).toHaveBeenCalled())
    if (kind === 'profile') {
      f.identity.mockReturnValue('profile-b')
    } else if (kind === 'closed') {
      f.window.emit('closed')
    } else if (kind === 'dispose') {
      f.dispose()
    } else {
      f.contents.emit(kind)
    }
    pending.resolve({ ...state, invitation: 'secret' })
    expect(await reply).toEqual({ ...state, error: 'denied' })
    expect(f.first.close).toHaveBeenCalledOnce()
    expect(f.second.restore).not.toHaveBeenCalled()
  }
)

const share = {
  type: 'share',
  teamId: offer.teamId,
  sessionId: '54a096f8-cc1f-4fe0-8081-f573eb791428',
  shareId: 'caeb8dcf-2c64-4d69-9220-afa61d5fd435',
  taskId: 'Team-42',
  agent: 'codex',
  phase: 'running',
  paths: ['src/a.ts']
}
const sync = { ...share, type: 'sync', phase: 'succeeded' }
const unshare = {
  type: 'unshare',
  teamId: share.teamId,
  sessionId: share.sessionId,
  shareId: share.shareId
}

it('limits silent updates to the approved paths, task, connection, duration and agent', async () => {
  const f = fixture()
  await f.finish()
  electron.confirm.mockResolvedValue({ response: 1 })
  expect((await f.invoke(sync)).error).toBe('denied')
  expect((await f.invoke(share)).error).toBeUndefined()
  const prompt = electron.confirm.mock.calls[0][1]
  expect(prompt.detail).toContain('src/a.ts')
  expect(prompt.detail).toContain('Team-42')
  expect(prompt.detail).toContain(share.teamId)
  expect((await f.invoke(sync)).error).toBeUndefined()
  for (const patch of [
    { paths: ['src/other.ts'] },
    { teamId: share.shareId },
    { taskId: 'Team-99' },
    { agent: 'claude' },
    { sessionId: share.shareId },
    { shareId: share.teamId }
  ]) {
    expect((await f.invoke({ ...sync, ...patch })).error).toBe('denied')
  }
  expect(f.first.command).toHaveBeenCalledTimes(2)
  expect((await f.invoke(unshare)).error).toBeUndefined()
  expect((await f.invoke(sync)).error).toBe('denied')
  expect(electron.confirm).toHaveBeenCalledOnce()
})

it('withdraws a pending approval if the user leaves the tab before confirming', async () => {
  const f = fixture()
  await f.finish()
  const response = Promise.withResolvers<{ response: number }>()
  electron.confirm.mockReturnValue(response.promise)
  const pending = f.invoke(share)
  await f.invoke(unshare)
  response.resolve({ response: 1 })
  expect((await pending).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalledWith(share)
  expect((await f.invoke(sync)).error).toBe('denied')
})

it('never sends a directed handoff without showing the device, agent, intent and task', async () => {
  const f = fixture()
  await f.finish()
  const input = {
    type: 'handoff',
    teamId: share.teamId,
    sessionId: share.sessionId,
    recipientId: id,
    targetAgent: 'claude',
    intent: 'test',
    taskId: share.taskId
  }
  electron.confirm.mockResolvedValue({ response: 0 })
  expect((await f.invoke(input)).error).toBe('denied')
  for (const field of [share.teamId, id, 'claude', 'test', share.taskId]) {
    expect(electron.confirm.mock.calls[0][1].detail).toContain(field)
  }
  expect(f.first.command).not.toHaveBeenCalled()
})

it('confirms report metadata and refuses extra content or a forged device', async () => {
  const f = fixture()
  await f.finish()
  const input = {
    type: 'report',
    teamId: share.teamId,
    sessionId: share.sessionId,
    eventId: share.shareId,
    taskId: 'client',
    eventType: 'FILES_CHANGED',
    producer: 'codex',
    observedAt: '2026-12-17T12:00:00Z'
  }
  for (const change of [
    { deviceId: 'other' },
    { payload: { raw: 'content' } },
    { eventType: 'unknown' }
  ]) {
    expect((await f.invoke({ ...input, ...change })).error).toBe('invalid')
  }
  expect(electron.confirm).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
  expect((await f.invoke(input)).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalled()
  for (const part of [
    input.teamId,
    input.eventId,
    input.taskId,
    input.eventType,
    input.producer,
    input.observedAt
  ]) {
    expect(electron.confirm.mock.calls[0][1].detail).toContain(part)
  }
  await f.invoke(input)
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith(input)
})

it('pins overlap consent to a specific visible path, session, warning and revision', async () => {
  const f = fixture()
  await f.finish()
  const input = {
    type: 'decideOverlap',
    teamId: share.teamId,
    sessionId: share.sessionId,
    warningId: share.shareId,
    revision: 2,
    decision: 'dismissed',
    path: 'src/queue.ts'
  }
  for (const extra of [
    { operatorId: 'someone' },
    { revision: -1 },
    { path: '../queue.ts' },
    { decision: 'delete' }
  ]) {
    expect((await f.invoke({ ...input, ...extra })).error).toBe('invalid')
  }
  expect(electron.confirm).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
  expect((await f.invoke(input)).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalled()
  const detail = electron.confirm.mock.calls[0][1].detail
  for (const part of [input.teamId, input.warningId, input.path, 'revision 2', input.decision]) {
    expect(detail).toContain(part)
  }
  await f.invoke(input)
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith(input)
})

it('requires native confirmation for each exact dependency decision', async () => {
  const f = fixture()
  await f.finish()
  const input = {
    type: 'setDependency',
    teamId: share.teamId,
    sessionId: share.sessionId,
    taskId: 'client',
    dependsOn: 'service',
    action: 'link',
    revision: 2
  }
  for (const extra of [
    { operatorId: 'other' },
    { revision: -1 },
    { dependsOn: 'client' },
    { action: 'replace' }
  ]) {
    expect((await f.invoke({ ...input, ...extra })).error).toBe('invalid')
  }
  expect(electron.confirm).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
  expect((await f.invoke(input)).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalled()
  for (const part of [input.teamId, input.taskId, input.dependsOn, 'revision 2', input.action]) {
    expect(electron.confirm.mock.calls[0][1].detail).toContain(part)
  }
  await f.invoke(input)
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith(input)
})

it('confirms the team, owner device, task and revision before an ownership change', async () => {
  const f = fixture()
  await f.finish()
  const input = {
    type: 'setOwner',
    teamId: share.teamId,
    sessionId: share.sessionId,
    taskId: 'web',
    deviceId: '1'.repeat(24),
    revision: 3
  }
  for (const extra of [
    { actorId: 'someone' },
    { revision: -1 },
    { taskId: '' },
    { deviceId: 'bad' }
  ]) {
    expect((await f.invoke({ ...input, ...extra })).error).toBe('invalid')
  }
  expect(electron.confirm).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValueOnce({ response: 0 }).mockResolvedValueOnce({ response: 1 })
  expect((await f.invoke(input)).error).toBe('denied')
  expect(f.first.command).not.toHaveBeenCalled()
  for (const part of [input.teamId, input.taskId, input.deviceId, 'revision 3']) {
    expect(electron.confirm.mock.calls[0][1].detail).toContain(part)
  }
  await f.invoke({ ...input, deviceId: null })
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith({ ...input, deviceId: null })
})

it('requires explicit native consent for the exact relay origin on host and join', async () => {
  const f = fixture()
  await f.finish()
  const endpoint = 'https://company.test'
  const host = generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'der' })
    .toString('base64')
  const ticket = createInvite({
    name: offer.name,
    teamId: offer.teamId,
    hostKey: offer.hostKey,
    relay: { endpoint, host }
  })
  const action = { type: 'join', deviceName: 'A', invite: ticket.code, relayEndpoint: endpoint }
  expect((await f.invoke({ ...action, relayEndpoint: 'https://different.test' })).error).toBe(
    'invalid'
  )
  expect((await f.invoke({ ...action, found: offer })).error).toBe('invalid')
  expect(electron.confirm).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValue({ response: 0 })
  for (const request of [action, { type: 'host', name: 'Project', relayEndpoint: endpoint }]) {
    expect((await f.invoke(request)).error).toBe('denied')
    const detail = electron.confirm.mock.calls.at(-1)![1].detail
    expect(detail).toContain(endpoint)
    for (const word of [ticket.secret, ticket.code, host, offer.hostKey]) {
      expect(detail).not.toContain(word)
    }
  }
  expect(f.first.command).not.toHaveBeenCalled()
  electron.confirm.mockResolvedValue({ response: 1 })
  await f.invoke(action)
  expect(f.first.command).toHaveBeenCalledExactlyOnceWith(action)
})
