import { isDeepStrictEqual } from 'node:util'
import { parseExplicitChangeImpactEnvelope } from '../../shared/change-impact/explicit-change-impact'
import {
  ExplicitImpactReviewSession,
  type ImpactReviewGrant
} from '../../shared/change-impact/explicit-impact-review-session'
import { MainImpactReviewStore, type MainImpactReviewScope } from './explicit-impact-review-store'

export type MainImpactReviewCompositionOptions = Readonly<{
  enabled?: boolean
  /** An approved Main-owned path in an existing private state directory. */
  filePath?: string
  /** Trusted Main authority; undefined retires the review surface immediately. */
  readGrant(): ImpactReviewGrant | undefined
}>

function scopeFromGrant(grant: ImpactReviewGrant | undefined): MainImpactReviewScope | undefined {
  if (!grant) {
    return undefined
  }
  const { projectId, sourceId, producerRevision, authorizationRevision } = grant.admission
  return { projectId, sourceId, producerRevision, authorizationRevision }
}

/** Disabled-by-default Main composition; callers still own the trusted producer and path policy. */
export function createMainImpactReviewSession(
  options: MainImpactReviewCompositionOptions
): ExplicitImpactReviewSession | undefined {
  if (options.enabled !== true) {
    return undefined
  }
  if (!options.filePath) {
    throw new Error('Impact review storage path is unavailable')
  }
  return new ExplicitImpactReviewSession(
    new MainImpactReviewStore({
      filePath: options.filePath,
      readScope: () => scopeFromGrant(options.readGrant())
    }),
    options.readGrant
  )
}

type ProducerOptions = MainImpactReviewCompositionOptions &
  Readonly<{
    /** Main-owned source callback. The host authenticates its upstream before returning facts. */
    readFacts(signal: AbortSignal): Promise<unknown>
    reuseApprovedSnapshot?: boolean
  }>

type Review = Pick<ExplicitImpactReviewSession, 'read' | 'decide'>

/**
 * Single-grant producer bridge for a Main host. Recreate it for a new grant and approved path.
 * The host must call retire synchronously on source retirement, before notifying consumers.
 */
export function createMainImpactReviewProducer(options: ProducerOptions) {
  if (options.enabled !== true) {
    return undefined
  }
  const initial = options.readGrant()
  if (!initial) {
    throw new Error('Impact review authorization is unavailable')
  }
  const pinned = structuredClone(initial)
  let retired = false
  let pending: AbortController | null = null

  const retire = () => {
    retired = true
    pending?.abort()
  }

  const readGrant = () => {
    if (retired) {
      return undefined
    }
    try {
      if (isDeepStrictEqual(pinned, options.readGrant()) && !retired) {
        return pinned
      }
    } catch {
      // An unavailable authority cannot refresh or authorize storage.
    }
    retire()
    return undefined
  }
  const session = createMainImpactReviewSession({
    enabled: true,
    filePath: options.filePath,
    readGrant
  })!
  const review: Review = {
    read: () => session.read(),
    decide: (decision, expectedOperationCount) => session.decide(decision, expectedOperationCount)
  }

  async function refresh(): Promise<void> {
    if (pending) {
      throw new Error('Impact refresh is already in progress')
    }
    const operation = new AbortController()
    pending = operation
    try {
      if (!readGrant()) {
        throw new Error('Impact review authorization is unavailable')
      }
      const raw = await options.readFacts(operation.signal)
      if (!readGrant()) {
        throw new Error('Impact review authorization is unavailable')
      }
      const parsed = parseExplicitChangeImpactEnvelope(raw)
      if (!parsed.ok) {
        throw new Error('Impact producer returned invalid facts')
      }
      // Parsing external data may invoke accessors. Recheck before handing it to storage.
      if (!readGrant()) {
        throw new Error('Impact review authorization is unavailable')
      }
      if (options.reuseApprovedSnapshot) {
        session.ingestApprovedSnapshot(parsed.value)
      } else {
        session.ingest(parsed.value)
      }
    } finally {
      pending = null
    }
  }

  return { review: Object.freeze(review), refresh, retire }
}
