import { isDeepStrictEqual } from 'node:util'
import { createMainImpactReviewProducer } from './explicit-impact-review-main-composition'
import {
  registerMainImpactReviewDelivery,
  type MainImpactReviewDeliveryOptions
} from './explicit-impact-review-delivery'

type Options = Parameters<typeof createMainImpactReviewProducer>[0] & {
  delivery: Omit<
    MainImpactReviewDeliveryOptions,
    'session' | 'readProjectId' | 'isAuthorizedNow' | 'onRetire'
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
      onRetire: retireProducer
    })
  } catch (error) {
    producer.retire()
    throw error
  }
  return {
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
