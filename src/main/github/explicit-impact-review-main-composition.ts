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
