import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
  type WebFrameMain
} from 'electron'
import { getOrcaBuildProfile } from '../../shared/corporate-build-profile'
import {
  harnessRequestSchema,
  harnessDesktopQuerySchema,
  type HarnessApprovalNotice,
  type HarnessView
} from '../../shared/harness/control'
import { verifyProjectSourceWindowDocument } from '../github/project-source-window-document'
import { harnessControl } from './control'

const channel = 'harness:control'
type Owner = { frame: WebFrameMain; abort: AbortController; confirming: boolean }
let detachPrevious: (() => void) | undefined

function scope(view: HarnessView) {
  const { run, worktree, digest, maxParallel } = view.target
  return [
    `Run: ${run}`,
    `Local worktree: ${worktree}`,
    `Workflow SHA-256: ${digest}`,
    ...(view.target.studioDigest
      ? [
          `Studio binding SHA-256: ${view.target.studioDigest}`,
          `PBI.md SHA-256: ${view.target.studioPbiDigest}`,
          `Codex model: ${view.target.studioModel}. Next step: ${view.studioNext}.`,
          ...(view.studioNext === 'develop'
            ? ['Confirm that you reviewed and approve the design for this development step.']
            : [])
        ]
      : []),
    ...(!view.studioNext && view.next ? [`Next step: ${view.next}`] : []),
    `Execution SHA-256: ${view.executionDigest}`,
    `Up to ${view.maxStarts} starts, ${maxParallel} in parallel. Scheduling window: ${view.maxMinutes} min.`,
    ...(view.maxUsdCents === undefined
      ? []
      : [`Estimated allowance: ${view.maxUsdCents} US cents.`]),
    'This approval can start workers, modify files and incur provider charges. Actual charges are uncapped. Active workers may continue after scheduling pauses.'
  ].join('\n')
}

export function attachHarnessControl(
  window: BrowserWindow,
  currentContext: () => boolean,
  isQuitting: () => boolean
): () => void {
  detachPrevious?.()
  const contents = window.webContents
  const origin = {
    approvedWindow: window,
    approvedSession: contents.session,
    expectedDocumentUrl: pathToFileURL(join(__dirname, '../renderer/index.html')).href,
    currentAppProfile: (): 'corporate' | 'personal' | 'development' =>
      getOrcaBuildProfile() === 'corporate'
        ? 'corporate'
        : app.isPackaged
          ? 'personal'
          : 'development'
  }
  let active: Owner | undefined
  let loadingFrame: WebFrameMain | undefined
  let disposed = false
  const retire = () => {
    loadingFrame = undefined
    const prior = active
    active = undefined
    if (prior) {
      prior.abort.abort()
      harnessControl.revoke()
    }
  }
  const live = (owner: Owner) => {
    if (disposed || owner !== active || isQuitting()) {
      return false
    }
    if (!currentContext() || !verifyProjectSourceWindowDocument(origin, contents, owner.frame)) {
      retire()
      return false
    }
    return true
  }
  const notify = () => {
    if (active && live(active)) {
      // Route only an invalidation. Reading a plan requires a new owner check.
      contents.send('harness:pending-changed')
    }
  }
  const unsubscribe = harnessControl.onPendingChange(notify)
  const activateLoadedFrame = () => {
    const frame = loadingFrame
    if (!frame || disposed || contents.isDestroyed() || contents.isLoadingMainFrame()) {
      return
    }
    loadingFrame = undefined
    if (frame === contents.mainFrame && !isQuitting() && currentContext()) {
      active = { frame, abort: new AbortController(), confirming: false }
      notify()
    }
  }
  const loaded = () => {
    retire()
    if (!disposed && !contents.isDestroyed() && !isQuitting() && currentContext()) {
      // Electron can still report a loading main frame during did-finish-load.
      loadingFrame = contents.mainFrame
      activateLoadedFrame()
    }
  }
  // A canceled quit keeps the same document, but must not revive an earlier approval.
  const beforeQuit = () => {
    const frame = active?.frame
    retire()
    if (frame && !disposed && !contents.isDestroyed() && contents.mainFrame === frame) {
      active = { frame, abort: new AbortController(), confirming: false }
      notify()
    }
  }
  const navigate = (
    event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    _url: string,
    sameDocument: boolean,
    main: boolean
  ) => {
    if ((event.isMainFrame ?? main) && !(event.isSameDocument ?? sameDocument)) {
      retire()
    }
  }
  const recheck = () => {
    if (active) {
      live(active)
    }
  }
  const handle = async (
    event: IpcMainInvokeEvent,
    ...args: unknown[]
  ): Promise<HarnessView | HarnessApprovalNotice[] | boolean | null> => {
    try {
      const owner = active
      if (
        !owner ||
        event.sender !== contents ||
        event.senderFrame !== owner.frame ||
        !live(owner) ||
        args.length !== 1
      ) {
        return null
      }
      const query = harnessDesktopQuerySchema.safeParse(args[0])
      if (query.success) {
        if (query.data.type === 'pending') {
          return harnessControl.pending().map(({ view, ...rest }) => ({
            ...rest,
            view: { ...view, appVersion: app.getVersion() }
          }))
        }
        return !owner.confirming && harnessControl.requestRetry(query.data.input, () => live(owner))
      }
      const input = harnessRequestSchema.parse(args[0])
      const view = harnessControl.snapshot(input.target)
      if (!view || input.type === 'status') {
        return view && { ...view, appVersion: app.getVersion() }
      }
      const phase =
        input.type === 'start' ? 'ready' : input.type === 'resume' ? 'resumable' : 'running'
      const matches = (value: HarnessView | null) =>
        value?.sessionId === input.sessionId &&
        value.revision === input.revision &&
        value.phase === phase &&
        value.queued === null
      if (!matches(view) || owner.confirming) {
        return null
      }
      if (input.type !== 'pause') {
        owner.confirming = true
        const stale = new AbortController()
        const signal = AbortSignal.any([owner.abort.signal, stale.signal])
        const check = setInterval(() => {
          try {
            if (!live(owner) || !matches(harnessControl.snapshot(input.target))) {
              stale.abort()
            }
          } catch {
            stale.abort()
          }
        }, 1000)
        try {
          const detail = scope(view)
          const result = await dialog.showMessageBox(window, {
            type: 'question',
            title: 'DevCrew Harness',
            message:
              input.type === 'start'
                ? 'Start this workflow?'
                : 'Resume this workflow with a fresh allowance?',
            detail,
            buttons: [
              'Cancel',
              view.studioNext === 'develop'
                ? 'Approve design and start development'
                : input.type === 'start'
                  ? 'Start'
                  : 'Resume'
            ],
            cancelId: 0,
            defaultId: 0,
            noLink: true,
            signal
          })
          if (result.response !== 1 || signal.aborted || !live(owner)) {
            return null
          }
          const latest = harnessControl.snapshot(input.target)
          if (!latest || !matches(latest) || scope(latest) !== detail) {
            return null
          }
        } finally {
          clearInterval(check)
          owner.confirming = false
        }
      }
      const queued = harnessControl.queue(input, () => live(owner))
      return queued && { ...queued, appVersion: app.getVersion() }
    } catch {
      return null
    }
  }
  const dispose = () => {
    if (disposed) {
      return
    }
    disposed = true
    unsubscribe()
    retire()
    app.removeListener('before-quit', beforeQuit)
    ipcMain.removeHandler(channel)
    contents.removeListener('did-finish-load', loaded)
    contents.removeListener('did-stop-loading', activateLoadedFrame)
    contents.removeListener('did-start-navigation', navigate)
    contents.removeListener('did-navigate-in-page', recheck)
    contents.removeListener('render-process-gone', retire)
    contents.removeListener('destroyed', dispose)
    window.removeListener('closed', dispose)
    if (detachPrevious === dispose) {
      detachPrevious = undefined
    }
  }
  ipcMain.handle(channel, handle)
  app.on('before-quit', beforeQuit)
  detachPrevious = dispose
  contents.on('did-finish-load', loaded)
  contents.on('did-stop-loading', activateLoadedFrame)
  contents.on('did-start-navigation', navigate)
  contents.on('did-navigate-in-page', recheck)
  contents.on('render-process-gone', retire)
  contents.once('destroyed', dispose)
  window.once('closed', dispose)
  return dispose
}
