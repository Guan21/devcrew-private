import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import {
  IMPACT_REVIEW_DECIDE_CHANNEL,
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL,
  isImpactReviewSubscriptionId
} from '../../shared/change-impact/impact-review-delivery-contract'

export type MainImpactReviewOwner = {
  subscribe(event: IpcMainInvokeEvent, args: unknown[]): boolean
  decide(event: IpcMainInvokeEvent, args: unknown[]): boolean
  unsubscribe(event: IpcMainInvokeEvent, args: unknown[]): boolean
}

const owners = new Map<WebContents, MainImpactReviewOwner>()
const subscriptionGates = new Map<WebContents, () => Promise<boolean>>()
const waitingSubscriptions = new WeakMap<
  WebContents,
  Map<string, { frame: IpcMainInvokeEvent['senderFrame'] }>
>()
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
    ipcMain.handle(channel, (event, ...args: unknown[]) => {
      const invoke = () => owners.get(event.sender)?.[method](event, args) ?? false
      const gate = method === 'subscribe' ? subscriptionGates.get(event.sender) : undefined
      const id = args[0]
      let pending = waitingSubscriptions.get(event.sender)
      if (method === 'unsubscribe' && args.length === 1 && typeof id === 'string') {
        const waiting = pending?.get(id)
        if (waiting && waiting.frame === event.senderFrame) {
          pending?.delete(id)
        }
      }
      if (!gate) {
        return invoke()
      }
      if (
        args.length !== 2 ||
        !isImpactReviewSubscriptionId(id) ||
        !event.senderFrame ||
        event.senderFrame !== event.sender.mainFrame
      ) {
        return false
      }
      if (!pending) {
        pending = new Map()
        waitingSubscriptions.set(event.sender, pending)
      }
      if (pending.has(id) || pending.size >= 16) {
        return false
      }
      const waiting = { frame: event.senderFrame }
      const subscriptions = pending
      subscriptions.set(id, waiting)
      return gate().then((ready) => {
        if (subscriptions.get(id) !== waiting) {
          return false
        }
        subscriptions.delete(id)
        return ready && invoke()
      })
    })
  }
  installed = true
}

export function registerMainImpactReviewOwner(
  contents: WebContents,
  owner: MainImpactReviewOwner
): () => void {
  ensureResponders()
  if (owners.has(contents)) {
    throw new Error('Impact review delivery owner already registered')
  }
  owners.set(contents, owner)
  return () => {
    owners.delete(contents)
  }
}

export function registerMainImpactReviewSubscriptionGate(
  contents: WebContents,
  gate: () => Promise<boolean>
): () => void {
  ensureResponders()
  if (subscriptionGates.has(contents)) {
    throw new Error('Impact review subscription gate already registered')
  }
  subscriptionGates.set(contents, gate)
  return () => {
    subscriptionGates.delete(contents)
    waitingSubscriptions.delete(contents)
  }
}
