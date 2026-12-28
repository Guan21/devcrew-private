import { z } from 'zod'

const digest = z.string().regex(/^[a-f0-9]{64}$/)
const target = z
  .strictObject({
    studioDigest: digest.optional(),
    studioReviewDigest: digest.optional(),
    studioPbiDigest: digest.optional(),
    studioModel: z
      .string()
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,511}$/)
      .optional(),
    digest,
    run: z.string().regex(/^run_[a-zA-Z0-9_-]{1,120}$/),
    worktree: z.string().regex(/^identity:wt2:local:[a-zA-Z0-9_-]{1,128}$/),
    maxParallel: z.number().int().min(1).max(4)
  })
  .refine((t) =>
    t.studioDigest
      ? !!t.studioReviewDigest &&
        !!t.studioPbiDigest &&
        !!t.studioModel &&
        !/^(auto|default)$/i.test(t.studioModel) &&
        t.maxParallel === 1
      : t.studioReviewDigest === undefined &&
        t.studioPbiDigest === undefined &&
        t.studioModel === undefined
  )
const action = z.enum(['start', 'resume', 'pause'])
const task = z.strictObject({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
  taskId: z.string().regex(/^task_[\w-]{1,128}$/),
  state: z.enum(['queued', 'starting', 'running', 'succeeded', 'unverifiable']),
  dispatchId: z
    .string()
    .regex(/^ctx_[\w-]{1,128}$/)
    .optional()
})
export const harnessPulseSchema = z
  .strictObject({
    protocol: z.literal(1),
    sessionId: z.uuid(),
    from: z.string().regex(/^term_[\w-]{1,160}$/),
    seq: z.number().int().positive(),
    generation: z.number().int().nonnegative(),
    target,
    studioNext: z
      .string()
      .regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/)
      .optional(),
    phase: z.enum(['ready', 'running', 'resumable', 'completed', 'blocked', 'unverifiable']),
    gap: z
      .enum([
        'identity',
        'control',
        'binding',
        'task_list',
        'worker_start',
        'worker_read',
        'dispatch_history',
        'inbox',
        'checkpoint',
        'terminal',
        'outcome',
        'missing_status',
        'stale_status',
        'liveness',
        'attention'
      ])
      .optional(),
    executionDigest: digest,
    resumeDigest: digest.optional(),
    tasks: z.array(task).max(12),
    reviews: z
      .array(
        z.strictObject({
          taskId: z.string().regex(/^task_[\w-]{1,128}$/),
          dispatchId: z.string().regex(/^ctx_[\w-]{1,128}$/),
          messageId: z.string().regex(/^msg_[\w-]{1,128}$/),
          verdict: z.enum(['pass', 'repair'])
        })
      )
      .max(3)
      .optional(),
    maxStarts: z.number().int().min(1).max(12),
    maxMinutes: z.number().int().min(1).max(60),
    maxUsdCents: z.number().int().positive().optional(),
    totalEstimatedUsdCents: z.number().int().nonnegative().optional()
  })
  .refine((p) => (p.phase === 'resumable') === (p.resumeDigest !== undefined))
  .refine((p) =>
    p.target.studioDigest
      ? p.maxStarts === 1 &&
        (p.phase === 'ready' || p.phase === 'resumable') === (p.studioNext !== undefined)
      : p.studioNext === undefined
  )
  .refine(
    (p) =>
      (p.phase === 'unverifiable') === (p.gap !== undefined) &&
      (p.gap !== undefined || !p.tasks.some((t) => t.state === 'unverifiable'))
  )
export const harnessRequestSchema = z.union([
  z.strictObject({ type: z.literal('status'), target }),
  z.strictObject({ type: action, target, sessionId: z.uuid(), revision: z.uuid() })
])
export const harnessReplySchema = z.strictObject({
  studioDigest: digest.optional(),
  sessionId: z.uuid(),
  seq: z.number().int().positive(),
  command: z.enum(['start', 'resume', 'pause', 'wait'])
})
export type HarnessPulse = z.infer<typeof harnessPulseSchema>
export type HarnessRequest = z.infer<typeof harnessRequestSchema>
export type HarnessTarget = HarnessPulse['target']
export type HarnessAction = z.infer<typeof action>
export type HarnessView = Omit<
  HarnessPulse,
  'protocol' | 'from' | 'generation' | 'seq' | 'resumeDigest'
> & {
  revision: string
  queued: HarnessAction | null
  history: { at: number; phase: HarnessPulse['phase']; completed: number; total: number }[]
}
export type HarnessControlApi = { request: (input: HarnessRequest) => Promise<HarnessView | null> }
