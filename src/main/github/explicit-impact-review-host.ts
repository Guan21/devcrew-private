import { isDeepStrictEqual } from 'node:util'
import { createMainImpactReviewProducer } from './explicit-impact-review-main-composition'
import {
  registerMainImpactReviewDelivery,
  type MainImpactReviewDeliveryOptions
} from './explicit-impact-review-delivery'

type Options = Parameters<typeof createMainImpactReviewProducer>[0] & {
  /** Main-owned current reviewer identity, after host principal verification. */
  readActorId?: () => string | undefined
  delivery: Omit<
    MainImpactReviewDeliveryOptions,
    'session' | 'readProjectId' | 'isAuthorizedNow' | 'onRetire' | 'decisions'
  >
}

/** Main-only host seam; no production source, state path or authority is selected here. */
export function createMainImpactReviewHost(options: Options) {
  if (options.enabled !== true) {
    return undefined
  }
  const pinned = structuredClone(options.readGrant())
  const producer = createMainImpactReviewProducer(options)!
  let retired = false
  let delivery: ReturnType<typeof registerMainImpactReviewDelivery> | undefined
  const retireProducer = () => {
    retired = true
    producer.retire()
  }
  const retire = () => {
    retireProducer()
    delivery?.retire()
  }
  try {
    delivery = registerMainImpactReviewDelivery({
      ...options.delivery,
      session: producer.review,
      readProjectId: () => pinned?.admission.projectId,
      isAuthorizedNow: () => !retired && isDeepStrictEqual(pinned, options.readGrant()),
      decisions: options.readActorId && {
        readActorId: () => {
          const actor = options.readActorId?.()
          return actor && pinned?.allowedActorIds.includes(actor) ? actor : undefined
        },
        save: producer.review.decide
      },
      onRetire: retireProducer
    })
  } catch (error) {
    producer.retire()
    throw error
  }
  const contextReview = Object.freeze({ read: producer.review.read })
  return {
    readContextReview(projectId: string, taskId: string) {
      return !retired &&
        projectId === pinned?.admission.projectId &&
        pinned.admission.allowedTaskIds.includes(taskId)
        ? contextReview
        : undefined
    },
    async refresh(): Promise<void> {
      await producer.refresh()
      delivery?.publish()
    },
    retire,
    dispose(): void {
      retire()
      delivery?.dispose()
    }
  }
}
