import {
  IMPACT_REVIEW_EVENT_CHANNEL,
  IMPACT_REVIEW_SUBSCRIBE_CHANNEL,
  IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL,
  parseImpactReviewDeliveryMessage,
  type ImpactReviewDeliveryMessage
} from '../../shared/change-impact/impact-review-delivery-contract'

type Transport = {
  invoke(channel: string, ...args: string[]): Promise<unknown>
  on(channel: string, listener: (event: unknown, message: unknown) => void): unknown
  removeListener(channel: string, listener: (event: unknown, message: unknown) => void): unknown
}

/** The opaque ID correlates delivery only; Main independently authorizes every subscription. */
export function createImpactReviewSubscription(
  ipc: Transport,
  navigation: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  createId: () => string
): (projectId: string, listener: (message: ImpactReviewDeliveryMessage) => void) => () => void {
  return (projectId, listener) => {
    const subscriptionId = createId()
    let active = true
    let revision = 0
    const stop = () => {
      if (!active) {
        return
      }
      active = false
      ipc.removeListener(IMPACT_REVIEW_EVENT_CHANNEL, receive)
      navigation.removeEventListener('pagehide', clear)
      navigation.removeEventListener('beforeunload', clear)
      void ipc.invoke(IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL, subscriptionId).catch(() => {})
    }
    const clear = () => {
      if (!active) {
        return
      }
      stop()
      listener({ version: 1, subscriptionId, revision: revision + 1, type: 'clear' })
    }
    const receive = (_event: unknown, raw: unknown) => {
      if (!active) {
        return
      }
      const message = parseImpactReviewDeliveryMessage(raw)
      if (
        !message ||
        message.subscriptionId !== subscriptionId ||
        message.revision <= revision ||
        (message.type === 'state' && message.projectId !== projectId)
      ) {
        return
      }
      revision = message.revision
      if (message.type === 'clear') {
        stop()
      }
      listener(message)
    }
    ipc.on(IMPACT_REVIEW_EVENT_CHANNEL, receive)
    navigation.addEventListener('pagehide', clear)
    navigation.addEventListener('beforeunload', clear)
    void ipc
      .invoke(IMPACT_REVIEW_SUBSCRIBE_CHANNEL, subscriptionId, projectId)
      .then((accepted) => {
        if (accepted !== true) {
          clear()
        }
      })
      .catch(clear)
    return stop
  }
}
