import type { OfflineContextHandoffApi } from '../../shared/shared-project-context/manual-handoff-ipc'
import type { ProjectSourceOperationReply } from '../../shared/github/project-source-ipc-contract'
import type { ImpactReviewListener } from '../../shared/change-impact/impact-review-delivery-contract'
import type { LanTeamApi } from '../../shared/lan-team'

export type ProjectSourceApi = {
  lanTeam?: LanTeamApi
  offlineContext?: OfflineContextHandoffApi
  subscribeImpactReview: (projectId: string, listener: ImpactReviewListener) => () => void
  /** Explicit intent only; Main performs independent registration consent. */
  registerSelected: () => Promise<ProjectSourceOperationReply>
  /** Main must independently pin PR/HEAD; renderer cannot supply a SHA or grant. */
  refreshSelected: () => Promise<ProjectSourceOperationReply>
}
