import { isDeepStrictEqual } from 'node:util'
import {
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebFrameMain
} from 'electron'
import {
  LAN_TEAM_CHANNEL,
  parseLanCommand,
  type LanCommand,
  type LanState
} from '../../shared/lan-team'
import {
  verifyProjectSourceWindowDocument,
  type ProjectSourceWindowDocumentOptions
} from '../github/project-source-window-document'
import { readLanInvite } from './protocol'
import type { createLanController } from './controller'

type Controller = ReturnType<typeof createLanController>
export type LanTeamApproval = Readonly<{ enabled(): boolean; create(): Controller }>
type LanDocument = {
  frame: WebFrameMain
  abort: AbortController
  controller?: Controller
  busy: boolean
}

function failure(error: NonNullable<LanState['error']>): LanState {
  return { mode: 'idle', addresses: [], error }
}

function confirmation(input: LanCommand): [string, string] | null {
  const target = 'teamId' in input && input.teamId ? `Team ID: ${input.teamId}\n` : ''
  switch (input.type) {
    case 'host':
      return [
        'Host a LAN team?',
        `Team: ${input.name}\nListen on ${input.address}. Save this team in this profile and resume it on startup.`
      ]
    case 'join': {
      const offer = readLanInvite(input.invite)?.offer
      if (!offer || (input.found && !isDeepStrictEqual(input.found, offer))) {
        return null
      }
      return [
        'Join this LAN team?',
        `Team: ${offer.name}\nHost: ${offer.address}:${offer.port}\nHost key prefix: ${offer.hostKey.slice(0, 12)}\nSave this connection in this profile and reconnect on startup.`
      ]
    }
    case 'discover':
      return ['Find LAN teams?', 'Send a discovery request on the local network.']
    case 'invite':
      return [
        'Create an invitation?',
        'Show a private invitation that allows another device to request access.'
      ]
    case 'approve':
      return ['Approve this device?', `Device: ${input.id}\nRole: ${input.role}`]
    case 'role':
      return ['Change this team role?', `Device: ${input.id}\nNew role: ${input.role}`]
    case 'reject':
      return ['Reject this request?', `Device: ${input.id}`]
    case 'remove':
      return ['Remove this team member?', `Device: ${input.id}`]
    case 'stop':
      return ['Pause LAN networking?', `${target}Keep the saved team connection in this profile.`]
    case 'park':
      return [
        'Save this paused team for later?',
        `Team ID: ${input.teamId}\nKeep the pairing on this device. No team will be active.`
      ]
    case 'select':
      return [
        'Select this saved team?',
        `Team ID: ${input.teamId}\nNetworking will stay paused until you reconnect.`
      ]
    case 'resume':
      return ['Resume LAN networking?', `${target}Reconnect to the team saved in this profile.`]
    case 'leave':
      return [
        'Forget this LAN team permanently?',
        `${target}Stop networking and remove this profile’s team link. If you host the team, its history stays on disk but the old team will no longer be available.`
      ]
    case 'publish':
      return [
        'Share this manual task update?',
        `Task: ${input.taskId}\nAction: ${input.action}${input.reviewId ? `\nReview: ${input.reviewId}` : ''}\nNo files will be shared.`
      ]
    case 'status':
      return null
  }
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
    if (owner.busy) {
      return failure('busy')
    }
    owner.busy = true
    try {
      const input = args.length === 1 ? parseLanCommand(args[0]) : null
      if (!input) {
        return failure('invalid')
      }
      if (!current(owner) || !owner.controller) {
        return failure('unavailable')
      }
      if (input.type !== 'status') {
        const prompt = confirmation(input)
        if (!prompt) {
          return failure('invalid')
        }
        const { response } = await dialog.showMessageBox(window, {
          type: 'question',
          title: 'LAN team',
          message: prompt[0],
          detail: prompt[1],
          buttons: ['Cancel', 'Confirm'],
          cancelId: 0,
          defaultId: 0,
          noLink: true,
          signal: owner.abort.signal
        })
        if (response !== 1 || !current(owner)) {
          return failure('denied')
        }
      }
      const state = await owner.controller.command(input)
      return current(owner) ? state : failure('denied')
    } catch {
      return failure('unavailable')
    } finally {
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
