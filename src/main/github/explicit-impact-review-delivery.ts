import { ipcMain } from 'electron'
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron'
import type { ExplicitImpactReviewSession } from '../../shared/change-impact/explicit-impact-review-session'
import {
  IMPACT_REVIEW_DECIDE_CHANNEL,
  IMPACT_REVIEW_EVENT_CHANNEL,
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL,
  isImpactReviewSubscriptionId,
  parseImpactReviewDecisionRequest,
  parseImpactReviewDeliveryMessage,
  toImpactReviewDisplayWarning,
  type ImpactReviewDeliveryMessage
} from '../../shared/change-impact/impact-review-delivery-contract'
import {
  verifyProjectSourceWindowDocument,
  type ProjectSourceWindowDocumentOptions
} from './project-source-window-document'

import {
  saveDisplayedImpactDecision,
  type DisplayedImpactReview,
  type ImpactReviewDecisions
} from './explicit-impact-review-decision'

export type MainImpactReviewDeliveryOptions = Readonly<{
  window: BrowserWindow
  expectedDocumentUrl: string
  currentAppProfile: ProjectSourceWindowDocumentOptions['currentAppProfile']
  isEnabled?: () => boolean
  isAuthorizedNow: () => boolean
  readProjectId: () => string | undefined
  session: Pick<ExplicitImpactReviewSession, 'read'>
  decisions?: ImpactReviewDecisions
  /** The authority must notify synchronously before publishing a revoked/replaced binding. */
  subscribeInvalidation: (retire: () => void) => () => void
  /** Retire the upstream producer before clearing a window-bound subscription. */
  onRetire?: () => void
}>
type Owner = {
  subscribe(event: IpcMainInvokeEvent, args: unknown[]): boolean
  decide(event: IpcMainInvokeEvent, args: unknown[]): boolean
  unsubscribe(event: IpcMainInvokeEvent, args: unknown[]): boolean
}
const owners = new Map<WebContents, Owner>()
let installed = false

function ensureResponders(): void {
  if (installed) {
    return
  }
  const commands = {
    [IMPACT_REVIEW_SUBSCRIBE_CHANNEL]: 'subscribe',
    [IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL]: 'unsubscribe',
    [IMPACT_REVIEW_DECIDE_CHANNEL]: 'decide'
  } as const
  for (const [channel, method] of Object.entries(commands)) {
    ipcMain.handle(
      channel,
      (event, ...args: unknown[]) => owners.get(event.sender)?.[method](event, args) ?? false
    )
  }
  installed = true
}

/** Project-scoped delivery for a single Main-owned review binding; retirement is terminal. */
export function registerMainImpactReviewDelivery(options: MainImpactReviewDeliveryOptions) {
  if (typeof options.subscribeInvalidation !== 'function') {
    throw new Error('Impact review lifecycle unavailable')
  }
  ensureResponders()
  const contents = options.window.webContents
  if (owners.has(contents)) {
    throw new Error('Impact review delivery owner already registered')
  }
  const origin: ProjectSourceWindowDocumentOptions = {
    approvedWindow: options.window,
    approvedSession: contents.session,
    expectedDocumentUrl: options.expectedDocumentUrl,
    currentAppProfile: options.currentAppProfile
  }
  const projectId = options.readProjectId()
  let retired = false
  let disposed = false
  let lifecycleReady = false
  let subscriptionId: string | undefined
  let frame: IpcMainInvokeEvent['senderFrame'] = null
  let revision = 0
  let publishing = false
  let deciding = false
  let displayed: DisplayedImpactReview | undefined
  let detachAuthority: (() => void) | undefined
  const detach = (): void => {
    const previous = detachAuthority
    detachAuthority = undefined
    try {
      previous?.()
    } catch {
      /* Cleanup must not retain the native binding. */
    }
  }
  const verified = (event: IpcMainInvokeEvent): boolean =>
    event.sender === contents &&
    verifyProjectSourceWindowDocument(origin, event.sender, event.senderFrame)
  const send = (message: ImpactReviewDeliveryMessage): void => {
    try {
      contents.send(IMPACT_REVIEW_EVENT_CHANNEL, message)
    } catch {
      /* A destroyed renderer has no consumer. */
    }
  }
  const clear = (): void => {
    const previous = subscriptionId
    subscriptionId = undefined
    frame = null
    displayed = undefined
    if (previous && revision < Number.MAX_SAFE_INTEGER) {
      send({ version: 1, subscriptionId: previous, revision: ++revision, type: 'clear' })
    }
  }
  const retire = (): void => {
    if (retired) {
      return
    }
    retired = true
    try {
      options.onRetire?.()
    } finally {
      clear()
    }
  }
  const authorized = (): boolean => {
    try {
      return (
        lifecycleReady &&
        !retired &&
        options.isEnabled?.() === true &&
        options.isAuthorizedNow() &&
        options.readProjectId() === projectId &&
        typeof projectId === 'string' &&
        projectId.length > 0 &&
        !retired
      )
    } catch {
      return false
    }
  }
  const publish = (): void => {
    const current = subscriptionId
    if (!current || retired || publishing) {
      return
    }
    publishing = true
    try {
      if (
        revision >= Number.MAX_SAFE_INTEGER - 1 ||
        !authorized() ||
        !verifyProjectSourceWindowDocument(origin, contents, frame)
      ) {
        retire()
        return
      }
      const state = options.session.read()
      const actorId = options.decisions?.readActorId()
      if (state.warnings.some((warning) => warning.projectId !== projectId)) {
        retire()
        return
      }
      const warnings = state.warnings.map(toImpactReviewDisplayWarning)
      const message = parseImpactReviewDeliveryMessage({
        version: 1,
        subscriptionId: current,
        revision: revision + 1,
        type: 'state',
        projectId,
        ...(actorId ? { canDecide: true } : {}),
        warnings
      })
      if (
        !message ||
        !authorized() ||
        !verifyProjectSourceWindowDocument(origin, contents, frame) ||
        retired ||
        current !== subscriptionId
      ) {
        retire()
        return
      }
      displayed =
        actorId && projectId
          ? {
              actorId,
              projectId,
              operationCount: state.operationCount,
              warningIds: new Set(warnings.map((warning) => warning.warningId))
            }
          : undefined
      revision += 1
      send(message)
    } catch {
      retire()
    } finally {
      publishing = false
    }
  }
  const owner: Owner = {
    subscribe(event, args) {
      if (
        retired ||
        args.length !== 2 ||
        !isImpactReviewSubscriptionId(args[0]) ||
        args[1] !== projectId ||
        !verified(event) ||
        !authorized()
      ) {
        return false
      }
      clear()
      subscriptionId = args[0]
      frame = event.senderFrame
      publish()
      return !retired && subscriptionId === args[0]
    },
    decide(event, args) {
      const request = parseImpactReviewDecisionRequest(args)
      const { decisions } = options
      const shown = displayed
      if (!request || !decisions || !shown || publishing || deciding) {
        return false
      }
      const [id, expectedRevision] = request
      const current = () =>
        authorized() &&
        verified(event) &&
        !retired &&
        event.senderFrame === frame &&
        id === subscriptionId &&
        expectedRevision === revision
      deciding = true
      try {
        const result = saveDisplayedImpactDecision(
          options.session,
          decisions,
          shown,
          request,
          current
        )
        if (result !== 'denied') {
          publish()
        }
        return result === 'saved'
      } catch {
        return false
      } finally {
        deciding = false
      }
    },
    unsubscribe(event, args) {
      if (args.length !== 1 || args[0] !== subscriptionId || !verified(event)) {
        return false
      }
      clear()
      return true
    }
  }
  const dispose = (): void => {
    if (disposed) {
      return
    }
    disposed = true
    retire()
    owners.delete(contents)
    detach()
    options.window.removeListener('closed', dispose)
    contents.removeListener('did-start-navigation', retire)
    contents.removeListener('will-navigate', retire)
    contents.removeListener('did-navigate', retire)
    contents.removeListener('render-process-gone', retire)
    contents.removeListener('destroyed', dispose)
  }
  owners.set(contents, owner)
  try {
    options.window.on('closed', dispose)
    contents.on('destroyed', dispose)
    contents.on('did-start-navigation', retire)
    contents.on('will-navigate', retire)
    contents.on('did-navigate', retire)
    contents.on('render-process-gone', retire)
    const unsubscribe = options.subscribeInvalidation(retire)
    if (typeof unsubscribe !== 'function') {
      throw new Error('Impact review lifecycle unavailable')
    }
    detachAuthority = unsubscribe
    if (retired || disposed) {
      detach()
      dispose()
    } else {
      lifecycleReady = true
    }
  } catch {
    dispose()
    throw new Error('Impact review lifecycle unavailable')
  }
  return { publish, retire, dispose }
}
