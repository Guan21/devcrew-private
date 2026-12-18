import type { BrowserWindow, Event } from 'electron'
import { isAbsolute, relative, resolve } from 'node:path'
import { registerMainImpactReviewSubscriptionGate } from './explicit-impact-review-responders'
import { createMainImpactReviewHost } from './explicit-impact-review-host'
import { createMainImpactSnapshotReader } from './explicit-impact-snapshot-reader'
import { verifyProjectSourceWindowDocument } from './project-source-window-document'

type HostOptions = Parameters<typeof createMainImpactReviewHost>[0]

export type MainImpactReviewApproval = Readonly<{
  snapshot: Parameters<typeof createMainImpactSnapshotReader>[0]
  auditPath: string
  readGrant: HostOptions['readGrant']
  readActorId: NonNullable<HostOptions['readActorId']>
  subscribeInvalidation: HostOptions['delivery']['subscribeInvalidation']
}>

/** The Main owner supplies an independently approved local snapshot and private audit path. */
export function attachMainImpactReviewWindow(
  window: BrowserWindow,
  origin: Pick<HostOptions['delivery'], 'expectedDocumentUrl' | 'currentAppProfile'>,
  approval: MainImpactReviewApproval
) {
  const auditPath = approval.auditPath
  if (
    !isAbsolute(auditPath) ||
    /^[\\/]{2}/.test(auditPath) ||
    !relative(resolve(auditPath), resolve(approval.snapshot.filePath))
  ) {
    throw new Error('Impact review audit path is unavailable')
  }
  const readFacts = createMainImpactSnapshotReader(approval.snapshot)
  const contents = window.webContents
  const document = { ...origin, approvedWindow: window, approvedSession: contents.session }
  let disposed = false
  let documentReady = Promise.withResolvers<boolean>()
  let loaded = false
  let imported = false
  let host: ReturnType<typeof createMainImpactReviewHost>
  let detachAuthority: (() => void) | undefined

  const retireDocument = () => {
    loaded = false
    imported = false
    documentReady.resolve(false)
    const previous = host
    host = undefined
    previous?.dispose()
  }
  const removeGate = registerMainImpactReviewSubscriptionGate(contents, () => {
    const pending = documentReady
    return pending.promise.then((ready) => ready && pending === documentReady && !disposed)
  })

  const onNavigation = (_event: Event, _url: string, inPlace: boolean, mainFrame: boolean) => {
    if (mainFrame && !inPlace) {
      retireDocument()
      documentReady = Promise.withResolvers<boolean>()
    }
  }
  const onLoadFailed = (
    _event: Event,
    code: number,
    _description: string,
    _url: string,
    main: boolean
  ) => {
    if (main && code !== -3) {
      retireDocument()
    }
  }
  const dispose = () => {
    if (disposed) {
      return
    }
    disposed = true
    retireDocument()
    removeGate()
    contents.removeListener('did-start-navigation', onNavigation)
    contents.removeListener('did-finish-load', onFinished)
    contents.removeListener('did-stop-loading', onStopped)
    contents.removeListener('did-fail-load', onLoadFailed)
    contents.removeListener('render-process-gone', retireDocument)
    contents.removeListener('destroyed', dispose)
    window.removeListener('closed', dispose)
    detachAuthority?.()
  }
  const onLoaded = () => {
    if (disposed || host || contents.isLoadingMainFrame()) {
      return
    }
    const ready = documentReady
    if (!verifyProjectSourceWindowDocument(document, contents, contents.mainFrame)) {
      ready.resolve(false)
      return
    }
    try {
      const active = createMainImpactReviewHost({
        enabled: true,
        filePath: auditPath,
        readFacts,
        reuseApprovedSnapshot: true,
        readGrant: approval.readGrant,
        readActorId: approval.readActorId,
        delivery: {
          ...origin,
          window,
          isEnabled: () => !disposed,
          subscribeInvalidation: () => () => {}
        }
      })!
      if (disposed || ready !== documentReady) {
        active.dispose()
        return
      }
      host = active
      void active.refresh().then(
        () => {
          if (host === active && !disposed) {
            imported = true
            ready.resolve(true)
          } else {
            ready.resolve(false)
          }
        },
        () => {
          if (host === active) {
            retireDocument()
          }
        }
      )
    } catch {
      ready.resolve(false)
    }
  }
  const onFinished = () => {
    loaded = true
    onLoaded()
  }
  const onStopped = () => {
    if (loaded) {
      onLoaded()
    } else {
      documentReady.resolve(false)
    }
  }

  try {
    contents.on('did-start-navigation', onNavigation)
    contents.on('did-finish-load', onFinished)
    contents.on('did-stop-loading', onStopped)
    contents.on('did-fail-load', onLoadFailed)
    contents.on('render-process-gone', retireDocument)
    contents.on('destroyed', dispose)
    window.on('closed', dispose)
    const detach = approval.subscribeInvalidation(dispose)
    if (typeof detach !== 'function') {
      throw new Error('Impact review authority lifecycle is unavailable')
    }
    detachAuthority = detach
    if (disposed) {
      detachAuthority()
    }
  } catch {
    dispose()
    throw new Error('Impact review window lifecycle is unavailable')
  }
  return Object.assign(dispose, {
    readContextReview(projectId: string, taskId: string) {
      return imported && !disposed ? host?.readContextReview(projectId, taskId) : undefined
    }
  })
}
