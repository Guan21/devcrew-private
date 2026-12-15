import { z } from 'zod'
import { harnessPulseSchema, type HarnessView } from './control'
import type { HarnessManifest } from './manifest'
import { previewBudget, repairSteps, workflowPreview } from './preview'

export const MAX_RECEIPT_BYTES = 256 * 1024
type Plan = { manifest: HarnessManifest; digest: string }
const fields = harnessPulseSchema.shape
const snapshot = z.object({
  target: fields.target,
  executionDigest: fields.executionDigest,
  phase: fields.phase.or(z.literal('paused')),
  gap: fields.gap,
  tasks: fields.tasks,
  reviews: fields.reviews,
  totalEstimatedUsdCents: fields.totalEstimatedUsdCents,
  totalStarts: z.number().int().min(0).max(12).optional()
})
const statuses = z.enum(['workers_succeeded', 'running', 'paused', 'resumable'])
const receipt = z.object({
  ...fields.target.shape,
  executionDigest: fields.executionDigest,
  tasks: fields.tasks,
  reviews: fields.reviews,
  status: statuses,
  acceptance: z.literal('not_evaluated').optional(),
  budget: z
    .object({
      totalStarts: snapshot.shape.totalStarts,
      totalEstimatedUsdCents: fields.totalEstimatedUsdCents
    })
    .optional()
})
const savedTask = fields.tasks.element.extend({
  role: z.enum(['implement', 'test', 'review']),
  agent: z.enum(['codex', 'claude']),
  review: fields.reviews.unwrap().element.optional()
})
const savedReport = z.object({
  ...fields.target.shape,
  version: z.literal(1),
  phase: snapshot.shape.phase,
  gap: fields.gap,
  executionDigest: fields.executionDigest,
  acceptance: z.literal('not_evaluated'),
  testOutcome: z.literal('not_evaluated'),
  tasks: z.array(savedTask).min(1).max(12),
  completed: z.number().int(),
  repairRounds: z.number().int(),
  totalStarts: z.number().int(),
  totalEstimatedUsdCents: fields.totalEstimatedUsdCents
})
function check(ok: unknown): asserts ok {
  if (!ok) {
    throw new Error('Receipt does not match the reviewed workflow.')
  }
}

function project(
  plan: Plan,
  value: unknown,
  source: 'desktop_snapshot' | 'imported_receipt' | 'rechecked_checkpoint'
) {
  const parsed = snapshot.safeParse(value)
  check(parsed.success)
  const {
    target,
    phase,
    tasks: rows,
    executionDigest,
    gap,
    reviews = [],
    totalStarts,
    totalEstimatedUsdCents
  } = parsed.data
  check(target.digest === plan.digest && (phase === 'unverifiable') === (gap !== undefined))
  const { manifest } = plan
  const { order } = workflowPreview(manifest)
  const definitions = order.map((id) => manifest.tasks.find((t) => t.id === id)!)
  let repairRounds = 0
  while (definitions.length < rows.length) {
    check(manifest.repair && repairRounds < manifest.repair.maxRounds)
    definitions.push(...repairSteps(manifest, ++repairRounds, definitions.at(-1)!.id))
  }
  check(rows.length > 0 && rows.length === definitions.length)
  const taskIds = new Set<string>(),
    dispatchIds = new Set<string>(),
    done = new Set<string>(),
    messages = new Set<string>()
  let active = 0,
    reviewIndex = 0,
    estimated = 0
  const estimate = manifest.limits?.estimate
  const tasks = rows.map((row, index) => {
    const task = definitions[index]
    check(task.id === row.id && !taskIds.has(row.taskId))
    taskIds.add(row.taskId)
    const issued = row.state !== 'queued'
    check(issued ? !!row.dispatchId || row.state === 'unverifiable' : !row.dispatchId)
    check(row.state !== 'starting' && (row.state !== 'unverifiable' || phase === 'unverifiable'))
    if (row.dispatchId) {
      check(!dispatchIds.has(row.dispatchId))
      dispatchIds.add(row.dispatchId)
    }
    if (issued) {
      check(task.dependsOn.every((dep) => done.has(dep)))
      if (estimate) {
        estimated += estimate.usdCentsPerStart[task.agent]!
      }
    }
    if (row.state === 'running') {
      active++
    }
    if (row.state === 'succeeded') {
      done.add(row.id)
    }
    let review
    if (manifest.repair && task.role === 'review' && row.state === 'succeeded') {
      review = reviews[reviewIndex++]
      check(
        review &&
          review.taskId === row.taskId &&
          review.dispatchId === row.dispatchId &&
          !messages.has(review.messageId)
      )
      messages.add(review.messageId)
      if (index < rows.length - 1) {
        check(review.verdict === 'repair')
      }
    }
    return { ...row, role: task.role, agent: task.agent, ...(review ? { review } : {}) }
  })
  const starts = rows.filter((t) => t.state !== 'queued').length
  check(
    (totalStarts === undefined || totalStarts === starts) &&
      reviewIndex === reviews.length &&
      reviewIndex >= repairRounds
  )
  check(totalEstimatedUsdCents === undefined || (estimate && estimated === totalEstimatedUsdCents))
  check(active <= target.maxParallel)
  if (phase === 'running' || phase === 'blocked') {
    check(active > 0 || phase === 'running')
  } else {
    check(active === 0 && phase !== 'ready')
  }
  const needsRepair = reviews.at(-1)?.verdict === 'repair' && rows.at(-1)?.state === 'succeeded'
  if (phase !== 'unverifiable') {
    check((phase === 'completed') === (done.size === tasks.length && !needsRepair))
    check(!needsRepair || repairRounds < manifest.repair!.maxRounds)
  }
  const limits = previewBudget(manifest)
  return {
    version: 1,
    source,
    generatedAt: new Date().toISOString(),
    ...target,
    executionDigest,
    phase,
    ...(gap ? { gap } : {}),
    completed: done.size,
    totalStarts: starts,
    repairRounds,
    tasks,
    limits,
    ...(estimate ? { totalEstimatedUsdCents: estimated } : {}),
    actualCost: 'unavailable',
    testOutcome: 'not_evaluated',
    acceptance: 'not_evaluated'
  }
}

function fromResult(
  plan: Plan,
  r: z.infer<typeof receipt>,
  source: 'imported_receipt' | 'rechecked_checkpoint'
) {
  const { digest, run, worktree, maxParallel, executionDigest, status, budget, tasks, reviews } = r
  return project(
    plan,
    {
      target: { run, digest, worktree, maxParallel },
      executionDigest,
      tasks,
      reviews,
      ...budget,
      phase: status === 'workers_succeeded' ? 'completed' : status
    },
    source
  )
}
export function reportFromReceipt(plan: Plan, text: string) {
  check(
    text.length <= MAX_RECEIPT_BYTES && new TextEncoder().encode(text).length <= MAX_RECEIPT_BYTES
  )
  const raw = JSON.parse(text.replace(/^\uFEFF/, ''))
  check(raw && typeof raw === 'object')
  if ('ok' in raw) {
    check(raw.ok === true)
  }
  const data = 'ok' in raw ? raw.result : raw
  if (data && typeof data === 'object' && 'status' in data) {
    const result = receipt.safeParse(data)
    check(raw.ok === true && result.success && !('phase' in data))
    return fromResult(plan, result.data, 'imported_receipt')
  }
  const saved = savedReport.safeParse(data)
  check(saved.success)
  const { tasks, run, digest, worktree, maxParallel, ...summary } = saved.data
  const report = project(
    plan,
    {
      ...summary,
      target: { run, digest, worktree, maxParallel },
      tasks: tasks.map(({ id, taskId, state, dispatchId }) => ({ id, taskId, state, dispatchId })),
      reviews: tasks.flatMap((t) => (t.review ? [t.review] : []))
    },
    'imported_receipt'
  )
  check(summary.completed === report.completed && summary.repairRounds === report.repairRounds)
  check(
    tasks.every(
      (t, i) =>
        t.agent === report.tasks[i].agent &&
        t.role === report.tasks[i].role &&
        t.review?.messageId === report.tasks[i].review?.messageId
    )
  )
  return report
}
export function reportFromCheckpoint(plan: Plan, value: unknown) {
  const result = receipt.safeParse(value)
  check(result.success)
  return fromResult(plan, result.data, 'rechecked_checkpoint')
}
export function reportFromView(plan: Plan, view: HarnessView) {
  return project(plan, view, 'desktop_snapshot')
}
export type ExecutionReport = ReturnType<typeof reportFromView>
export function reportMarkdown(r: ExecutionReport) {
  const code = (s: string) => `\`${s}\``
  return [
    `# DevCrew Harness · ${code(r.run)}`,
    '',
    `Source · ${code(r.source)} · ${r.generatedAt}`,
    ...(r.source === 'imported_receipt'
      ? ['', 'Imported snapshot. Runtime evidence has not been rechecked.']
      : []),
    '',
    `Workflow · ${code(r.digest)}`,
    '',
    `Execution · ${code(r.executionDigest)}`,
    '',
    `Worktree · ${code(r.worktree)}`,
    '',
    '## Progress',
    '',
    `${code(r.phase)} · ${r.completed}/${r.tasks.length} tasks succeeded · Starts ${r.totalStarts} · Repair rounds ${r.repairRounds}`,
    ...(r.gap ? ['', `Evidence gap · ${code(r.gap)}`] : []),
    '',
    '| Step | Role | Agent | State | Task | Dispatch | Review | Message |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...r.tasks.map(
      (t) =>
        `| ${[
          t.id,
          t.role,
          t.agent,
          t.state,
          t.taskId,
          t.dispatchId,
          t.review?.verdict,
          t.review?.messageId
        ]
          .map((v) => (v ? code(v) : '—'))
          .join(' | ')} |`
    ),
    '',
    '## Limits per approval',
    '',
    `${r.limits.maxStarts} starts · ${r.maxParallel} in parallel · ${r.limits.maxMinutes} min`,
    ...(r.totalEstimatedUsdCents !== undefined
      ? [
          '',
          `Estimated allowance ${r.limits.maxUsdCents} US cents · cumulative estimate ${r.totalEstimatedUsdCents} US cents`
        ]
      : []),
    '',
    `Actual charges · ${code(r.actualCost)}`,
    '',
    '## Independent checks',
    '',
    `Test outcome · ${code(r.testOutcome)} · Acceptance · ${code(r.acceptance)}`,
    '',
    '- [ ] Inspect changes and run tests against the exact candidate.',
    '- [ ] Resolve outstanding review findings and verify any missing evidence.',
    '- [ ] Record the acceptance decision separately.',
    ''
  ].join('\n')
}
