import { randomUUID } from 'node:crypto'
import type { ExplicitChangeImpactDecision } from '../../shared/change-impact/explicit-change-impact'
import type { ExplicitImpactReviewSession } from '../../shared/change-impact/explicit-impact-review-session'
import type { parseImpactReviewDecisionRequest } from '../../shared/change-impact/impact-review-delivery-contract'

export type ImpactReviewDecisions = {
  readActorId: () => string | undefined
  save: (decision: ExplicitChangeImpactDecision, expectedOperationCount: number) => void
}

export type DisplayedImpactReview = {
  actorId: string
  projectId: string
  operationCount: number
  warningIds: ReadonlySet<string>
}

/** Uses the revision of the displayed append-only log; the session enforces CAS at save. */
export function saveDisplayedImpactDecision(
  session: Pick<ExplicitImpactReviewSession, 'read'>,
  decisions: ImpactReviewDecisions,
  shown: DisplayedImpactReview,
  request: NonNullable<ReturnType<typeof parseImpactReviewDecisionRequest>>,
  isCurrent: () => boolean
): 'denied' | 'stale' | 'saved' {
  const [, , warningId, action] = request
  if (!shown.warningIds.has(warningId) || !isCurrent()) {
    return 'denied'
  }
  const state = session.read()
  if (state.operationCount !== shown.operationCount || decisions.readActorId() !== shown.actorId) {
    return 'stale'
  }
  const warning = state.warnings.find(
    (item) => item.warningId === warningId && item.projectId === shown.projectId
  )
  if (
    !warning ||
    (warning.status === 'open' ? action === 'reopened' : action !== 'reopened') ||
    !isCurrent()
  ) {
    return 'denied'
  }
  decisions.save(
    {
      warningId,
      decisionId: randomUUID(),
      revision: (warning.audit.at(-1)?.revision ?? 0) + 1,
      action,
      actorId: shown.actorId,
      authorizationRevision: warning.authorizationRevision,
      decidedAt: new Date().toISOString(),
      evidenceRefs: []
    },
    shown.operationCount
  )
  return 'saved'
}
