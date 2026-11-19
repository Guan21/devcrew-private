import type { ProjectSourceOperationReply } from '../../shared/github/project-source-ipc-contract'
import type { ImpactReviewDeliveryMessage } from '../../shared/change-impact/impact-review-delivery-contract'

export type ProjectSourceApi = {
  subscribeImpactReview: (
    projectId: string,
    listener: (message: ImpactReviewDeliveryMessage) => void
  ) => () => void
  /** Explicit intent only; Main performs independent registration consent. */
  registerSelected: () => Promise<ProjectSourceOperationReply>
  /** Main must independently pin PR/HEAD; renderer cannot supply a SHA or grant. */
  refreshSelected: () => Promise<ProjectSourceOperationReply>
}
