import { z } from 'zod'

export const TEAM_EVENT_TYPES = [
  'TASK_STARTED',
  'TASK_STATUS_CHANGED',
  'PLAN_CHANGED',
  'SCOPE_CHANGED',
  'FILES_CHANGED',
  'PUBLIC_CONTRACT_CHANGED',
  'IMPLEMENTATION_COMPLETED',
  'REVIEW_REQUESTED',
  'REVIEW_FINDING_CREATED',
  'REVIEW_FINDING_RESOLVED',
  'TEST_RESULT',
  'SECURITY_CHECK_RESULT',
  'DEPENDENCY_IMPACT',
  'HUMAN_DECISION_REQUIRED',
  'HANDOFF_CREATED',
  'HANDOFF_ACCEPTED',
  'PR_READY'
] as const

const label = z
  .string()
  .min(1)
  .max(512)
  .refine(
    (text) => text.trim() === text && text.isWellFormed() && !/[\p{Cc}\p{Cf}]/u.test(text),
    'Expected a non-blank single line'
  )

// Bound the traversal before recursive decoding, including repeated references and cycles.
function isMetadata(input: unknown): boolean {
  let remaining = 4096
  function visit(value: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 32) {
      return false
    }
    if (value === null || typeof value !== 'object') {
      return true
    }
    if (Array.isArray(value)) {
      return (
        value.length <= remaining &&
        Object.keys(value).length === value.length &&
        value.every((child) => visit(child, depth + 1))
      )
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      return false
    }
    return Reflect.ownKeys(value).every((key) => {
      if (typeof key !== 'string' || key === '__proto__') {
        return false
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      return !!descriptor?.enumerable && 'value' in descriptor && visit(descriptor.value, depth + 1)
    })
  }
  return visit(input, 0)
}

const event = z
  .strictObject({
    schemaVersion: z.literal(1),
    eventId: label,
    eventType: z.enum(TEAM_EVENT_TYPES),
    teamId: label,
    projectId: label,
    taskId: label.optional(),
    runId: label.optional(),
    actor: z.strictObject({ type: z.enum(['human', 'agent', 'ci', 'system']), id: label }),
    agent: z.strictObject({ provider: label, model: label.optional() }).optional(),
    timestamp: z.iso
      .datetime({ offset: true })
      .refine((value) => Number.isFinite(Date.parse(value))),
    scope: z
      .strictObject({
        repository: label.optional(),
        workspace: label.optional(),
        module: label.optional(),
        files: z.array(label).max(256).optional()
      })
      .optional(),
    summary: label,
    payload: z
      .unknown()
      .refine(isMetadata, 'Expected bounded JSON metadata')
      .pipe(z.record(z.string(), z.json())),
    evidenceRefs: z
      .array(
        z.strictObject({
          kind: z.enum(['test', 'review', 'security', 'diff', 'commit', 'pr', 'external']),
          id: label
        })
      )
      .max(128)
      .optional(),
    correlationId: label.optional(),
    idempotencyKey: label.optional()
  })
  .refine((value) => value.actor.type !== 'agent' || !!value.agent, {
    path: ['agent'],
    message: 'Agent activity requires a provider'
  })

export type TeamDevelopmentEvent = z.infer<typeof event>

export function parseTeamDevelopmentEvent(input: unknown) {
  const parsed = event.safeParse(input)
  if (parsed.success) {
    return { ok: true, value: parsed.data } as const
  }
  const issue = parsed.error.issues[0]!
  return { ok: false, error: `${issue.path.join('.') || '<root>'}: ${issue.message}` } as const
}
