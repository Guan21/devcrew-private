import { SHARE_DURATION_MS, type LanCollaborationCommand } from '../../shared/lan-collaboration'
import {
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebFrameMain
} from 'electron'
import { LAN_TEAM_CHANNEL, parseLanCommand, type LanState } from '../../shared/lan-team'
import {
  verifyProjectSourceWindowDocument,
  type ProjectSourceWindowDocumentOptions
} from '../github/project-source-window-document'
import { confirmation } from './confirmation'
import { vpnInterfaces } from './vpn-binding'
import type { createLanController } from './controller'

type Controller = ReturnType<typeof createLanController>
export type LanTeamApproval = Readonly<{ enabled(): boolean; create(): Controller }>
type Share = Extract<LanCollaborationCommand, { type: 'share' | 'sync' }>
type Withdraw = Extract<LanCollaborationCommand, { type: 'unshare' }>
function matches(grant: Share | undefined, input: Share | Withdraw) {
  return (
    !!grant &&
    grant.sessionId === input.sessionId &&
    grant.teamId === input.teamId &&
    grant.shareId === input.shareId
  )
}

type LanDocument = {
  grant?: { input: Share; until: number }
  pendingShare?: Share
  withdraw?: Withdraw
  frame: WebFrameMain
  abort: AbortController
  controller?: Controller
  busy: boolean
}

function failure(error: NonNullable<LanState['error']>): LanState {
  return { mode: 'idle', addresses: [], error }
}

// A replacement window must wait for the previous listener and its profile writer to retire.
let drained = Promise.resolve(true)

export function attachLanTeam(
  window: BrowserWindow,
  origin: Pick<ProjectSourceWindowDocumentOptions, 'expectedDocumentUrl' | 'currentAppProfile'>,
  approval: LanTeamApproval
): () => void {
  const contents = window.webContents
  const pinned = { ...origin, approvedWindow: window, approvedSession: contents.session }
  let active: LanDocument | undefined
  let disposed = false
  let loaded = false

  const retire = () => {
    loaded = false
    const previous = active
    active = undefined
    previous?.abort.abort()
    if (previous?.controller) {
      try {
        drained = previous.controller.close().then(
          () => true,
          () => false
        )
      } catch {
        drained = Promise.resolve(false)
      }
    }
  }
  const current = (owner: LanDocument) => {
    if (disposed || active !== owner) {
      return false
    }
    if (!approval.enabled() || !verifyProjectSourceWindowDocument(pinned, contents, owner.frame)) {
      retire()
      return false
    }
    return active === owner
  }
  const start = () => {
    if (disposed || !loaded || active || contents.isLoadingMainFrame()) {
      return
    }
    const owner: LanDocument = {
      frame: contents.mainFrame,
      abort: new AbortController(),
      busy: true
    }
    active = owner
    void drained
      .then(async (closed) => {
        if (!current(owner)) {
          return
        }
        if (!closed) {
          retire()
          return
        }
        owner.controller = approval.create()
        await owner.controller.restore()
        if (current(owner)) {
          owner.busy = false
        }
      })
      .catch(() => {
        if (active === owner) {
          retire()
        }
      })
  }
  const finish = () => {
    loaded = true
    start()
  }
  const navigation = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    _url: string,
    inPlace: boolean,
    main: boolean
  ) => {
    if ((event.isMainFrame ?? main) && !(event.isSameDocument ?? inPlace)) {
      retire()
    }
  }
  const recheck = () => {
    if (active) {
      current(active)
    }
  }
  const handle = async (event: IpcMainInvokeEvent, ...args: unknown[]): Promise<LanState> => {
    const owner = active
    if (
      !owner ||
      event.sender !== contents ||
      event.senderFrame !== owner.frame ||
      !current(owner)
    ) {
      return failure('denied')
    }
    const input = args.length === 1 ? parseLanCommand(args[0]) : null
    if (!input) {
      return failure('invalid')
    }
    if (input.type === 'unshare') {
      if (matches(owner.pendingShare, input)) {
        owner.pendingShare = undefined
      }
      if (matches(owner.grant?.input, input)) {
        owner.grant = undefined
      }
      if (owner.busy) {
        owner.withdraw = input
        return failure('busy')
      }
    }
    if (owner.busy) {
      return failure('busy')
    }
    owner.busy = true
    try {
      if (!current(owner) || !owner.controller) {
        return failure('unavailable')
      }
      if (input.type === 'sync') {
        const grant = owner.grant
        if (
          !grant ||
          performance.now() >= grant.until ||
          !matches(grant.input, input) ||
          input.taskId !== grant.input.taskId ||
          input.agent !== grant.input.agent ||
          input.paths.some((path) => !grant.input.paths.includes(path))
        ) {
          return failure('denied')
        }
      } else if (input.type !== 'status' && input.type !== 'unshare') {
        if (input.type === 'share') {
          owner.pendingShare = input
        }
        const local =
          input.type === 'host' && input.vpn
            ? input.address
            : input.type === 'join'
              ? input.vpnAddress
              : undefined
        const adapter = local && vpnInterfaces()[local]
        if (local && !adapter) {
          return failure('network')
        }
        const prompt = confirmation(input)
        if (!prompt) {
          return failure('invalid')
        }
        const { response } = await dialog.showMessageBox(window, {
          type: 'question',
          title: 'DevCrew Team',
          message: prompt[0],
          detail: adapter ? `${prompt[1]}\nAdapter: ${adapter}` : prompt[1],
          buttons: ['Cancel', 'Confirm'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
          signal: owner.abort.signal
        })
        if (
          response !== 1 ||
          !current(owner) ||
          (local && vpnInterfaces()[local] !== adapter) ||
          (input.type === 'share' && owner.pendingShare !== input)
        ) {
          return failure('denied')
        }
      }
      const state = await owner.controller.command(input)
      if (input.type === 'share' && owner.pendingShare === input && !state.error) {
        owner.grant = { input, until: performance.now() + SHARE_DURATION_MS }
      } else if (
        input.type === 'stop' ||
        input.type === 'leave' ||
        (owner.grant &&
          state.collaboration?.sessionId !== owner.grant.input.sessionId &&
          input.type !== 'sync')
      ) {
        owner.grant = undefined
      }
      return current(owner) ? state : failure('denied')
    } catch {
      return failure('unavailable')
    } finally {
      owner.pendingShare = undefined
      const withdrawal = owner.withdraw
      owner.withdraw = undefined
      if (withdrawal && current(owner)) {
        await owner.controller?.command(withdrawal).catch(() => {})
      }
      owner.busy = false
    }
  }
  const dispose = () => {
    if (disposed) {
      return
    }
    disposed = true
    retire()
    ipcMain.removeHandler(LAN_TEAM_CHANNEL)
    contents.removeListener('did-start-navigation', navigation)
    contents.removeListener('did-navigate-in-page', recheck)
    contents.removeListener('did-finish-load', finish)
    contents.removeListener('did-stop-loading', start)
    contents.removeListener('render-process-gone', retire)
    contents.removeListener('destroyed', dispose)
    window.removeListener('closed', dispose)
  }
  ipcMain.handle(LAN_TEAM_CHANNEL, handle)
  try {
    contents.on('did-start-navigation', navigation)
    contents.on('did-navigate-in-page', recheck)
    contents.on('did-finish-load', finish)
    contents.on('did-stop-loading', start)
    contents.on('render-process-gone', retire)
    contents.on('destroyed', dispose)
    window.on('closed', dispose)
  } catch {
    dispose()
    throw new Error('LAN team lifecycle unavailable')
  }
  return dispose
}
