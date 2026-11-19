import { z } from 'zod'

export const IMPACT_REVIEW_SUBSCRIBE_CHANNEL = 'devCrew:impactReview:subscribe'
export const IMPACT_REVIEW_UNSUBSCRIBE_CHANNEL = 'devCrew:impactReview:unsubscribe'
export const IMPACT_REVIEW_EVENT_CHANNEL = 'devCrew:impactReview:state'

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value)
const audit = z
  .object({
    decisionId: id,
    actorId: id,
    action: z.enum(['acknowledged', 'dismissed', 'reopened']),
    decidedAt: z.string().min(1).max(64)
  })
  .strict()
const warning = z
  .object({
    warningId: z.string().min(1).max(2048),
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
      warnings: z.array(warning).max(256)
    })
    .strict(),
  z.object({ ...binding, type: z.literal('clear') }).strict()
])
export type ImpactReviewDisplayWarning = z.infer<typeof warning>
export type ImpactReviewDeliveryMessage = z.infer<typeof message>

export function parseImpactReviewDeliveryMessage(
  value: unknown
): ImpactReviewDeliveryMessage | null {
  const parsed = message.safeParse(value)
  return parsed.success ? parsed.data : null
}

export function isImpactReviewSubscriptionId(value: unknown): value is string {
  return id.safeParse(value).success
}
