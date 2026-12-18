import { z } from 'zod'
import type { ExplicitChangeImpactWarning } from './explicit-change-impact'

export const IMPACT_REVIEW_SUBSCRIBE_CHANNEL = 'devCrew:impactReview:subscribe'
export const IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL = 'devCrew:impactReview:unsubscribe'
export const IMPACT_REVIEW_DECIDE_CHANNEL = 'devCrew:impactReview:decide'
export const IMPACT_REVIEW_EVENT_CHANNEL = 'devCrew:impactReview:state'

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value)
const action = z.enum(['acknowledged', 'dismissed', 'reopened'])
const warningId = z.string().min(1).max(2048)
const audit = z
  .object({
    decisionId: id,
    actorId: id,
    action,
    decidedAt: z.string().min(1).max(64)
  })
  .strict()
const warning = z
  .object({
    warningId,
    explanation: z.string().min(1).max(2000),
    ownerIds: z.array(id).min(1).max(64),
    sourceTaskId: id,
    impactedTaskIds: z.array(id).min(1).max(64),
    status: z.enum(['open', 'acknowledged', 'dismissed']),
    audit: z.array(audit).max(256)
  })
  .strict()
const binding = { version: z.literal(1), subscriptionId: id, revision: z.number().int().positive() }
const message = z.discriminatedUnion('type', [
  z
    .object({
      ...binding,
      type: z.literal('state'),
      projectId: id,
      canDecide: z.literal(true).optional(),
      warnings: z.array(warning).max(256)
    })
    .strict(),
  z.object({ ...binding, type: z.literal('clear') }).strict()
])
const decisionRequest = z.tuple([id, binding.revision, warningId, action])
export type ImpactReviewAction = z.infer<typeof action>
export type RequestImpactReviewDecision = (
  warningId: string,
  action: ImpactReviewAction
) => Promise<boolean>
export type ImpactReviewListener = (
  message: ImpactReviewDeliveryMessage,
  decide?: RequestImpactReviewDecision
) => void

export function parseImpactReviewDecisionRequest(value: unknown) {
  const parsed = decisionRequest.safeParse(value)
  return parsed.success ? parsed.data : null
}

export type ImpactReviewDisplayWarning = z.infer<typeof warning>
export type ImpactReviewDeliveryMessage = z.infer<typeof message>

export function toImpactReviewDisplayWarning(
  warning: ExplicitChangeImpactWarning
): ImpactReviewDisplayWarning {
  return {
    warningId: warning.warningId,
    explanation: warning.explanation,
    ownerIds: [...warning.ownerIds],
    sourceTaskId: warning.sourceTaskId,
    impactedTaskIds: [...warning.impactedTaskIds],
    status: warning.status,
    audit: warning.audit.map(({ decisionId, actorId, action, decidedAt }) => ({
      decisionId,
      actorId,
      action,
      decidedAt
    }))
  }
}

export function parseImpactReviewDeliveryMessage(
  value: unknown
): ImpactReviewDeliveryMessage | null {
  const parsed = message.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function isImpactReviewSubscriptionId(value: unknown): value is string {
  return id.safeParse(value).success
}
