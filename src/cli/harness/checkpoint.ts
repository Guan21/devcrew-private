import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { readBoundedFile, type HarnessPlan } from './plan'
import { repairBatch } from './repair'
import { Pause, requireProof, type Attempt } from './worker-proof'
import type { ModelReceipt } from './studio-execution'

export type Mode = 'supervise' | 'status' | 'resume'
type Tasks = Map<string, HarnessPlan['manifest']['tasks'][number]>
type Attempts = Map<string, Attempt>
type Inventory = {
  page: { total: number; hasMore: boolean; nextCursor: string | null }
  partialHostErrors?: unknown[]
  workers: {
    runId: string
    taskId: string
    dispatchId: string
    dispatchStatus: string
    workerState: string
  }[]
}
const snapshot = z.strictObject({
  binding: z.string(),
  pending: z.boolean(),
  tasks: z
    .array(
      z.strictObject({
        id: z.string(),
        taskId: z.string().regex(/^task_[\w-]+$/),
        dispatchId: z
          .string()
          .regex(/^ctx_[\w-]+$/)
          .optional()
      })
    )
    .max(12)
})
function digest(input: unknown) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}

export class Checkpoint {
  private sequence = 0
  private readonly binding: string
  constructor(
    private dir: string,
    identity: unknown[],
    private attempts: Attempts
  ) {
    this.binding = digest(['checkpoint-v1', ...identity])
  }

  private name(n: number) {
    return `step-${String(n).padStart(2, '0')}.json`
  }

  create() {
    try {
      mkdirSync(this.dir, { mode: 0o700 })
    } catch {
      throw new Pause('checkpoint_unavailable')
    }
  }

  save(pending: boolean) {
    const tasks = [...this.attempts.values()].map(({ id, taskId, dispatchId }) => ({
      id,
      taskId,
      dispatchId
    }))
    const body = { binding: this.binding, pending, tasks }
    try {
      // Claim the next sequence before every mutation. A competing writer must stop.
      writeFileSync(
        join(this.dir, this.name(this.sequence)),
        JSON.stringify({ body, hash: digest(body) }),
        { flag: 'wx', mode: 0o600, flush: true }
      )
      this.sequence++
    } catch {
      throw new Pause('checkpoint_write_conflict')
    }
  }

  restore(plan: HarnessPlan, tasks: Tasks) {
    try {
      requireProof(lstatSync(this.dir).isDirectory(), 'checkpoint_invalid')
      const files = readdirSync(this.dir).sort()
      this.sequence = files.length
      requireProof(
        files.length > 0 && files.length <= 32 && files.every((name, i) => name === this.name(i)),
        'checkpoint_invalid'
      )
      const record = JSON.parse(readBoundedFile(this.dir, files.at(-1)!))
      const saved = snapshot.parse(record.body)
      requireProof(
        record.hash === digest(saved) && saved.binding === this.binding,
        'checkpoint_changed'
      )
      requireProof(!saved.pending && files.length % 2 === 0, 'checkpoint_incomplete')
      const order = [...plan.order]
      const seen = new Set<string>()
      let rounds = 0
      for (const item of saved.tasks) {
        if (this.attempts.size === order.length) {
          const batch = repairBatch(plan.manifest, ++rounds, this.attempts, new Map())
          for (const step of batch.steps) {
            tasks.set(step.id, step)
            order.push(step.id)
          }
        }
        requireProof(
          item.id === order[this.attempts.size] && !seen.has(item.taskId),
          'checkpoint_invalid'
        )
        seen.add(item.taskId)
        // Never hydrate success from disk. Re-observe every issued dispatch.
        this.attempts.set(item.id, { ...item, state: item.dispatchId ? 'running' : 'queued' })
      }
      const started = saved.tasks.filter((t) => t.dispatchId).length
      requireProof(
        order.length === saved.tasks.length && this.sequence === 2 * (1 + rounds + started),
        'checkpoint_incomplete'
      )
      return rounds
    } catch (error) {
      if (error instanceof Pause) {
        throw error
      }
      throw new Pause('checkpoint_invalid')
    }
  }

  recovery(
    mode: Mode,
    approval: unknown,
    results: Map<string, string>,
    next: string | undefined,
    active: number,
    modelEvidence?: ModelReceipt[],
    candidates?: ReadonlyMap<string, string>
  ) {
    if (active && mode === 'status') {
      return { status: 'running' }
    }
    requireProof(!active, 'active_workers')
    if (!next) {
      requireProof(mode === 'status', 'already_finished')
      return { status: 'workers_succeeded', acceptance: 'not_evaluated' }
    }
    const resumeDigest = digest([
      'resume-v1',
      this.binding,
      this.sequence,
      [...this.attempts.values()],
      [...results],
      ...(modelEvidence ? [modelEvidence] : []),
      ...(candidates?.size ? [[...candidates]] : []),
      next
    ])
    if (mode === 'status') {
      return { status: 'resumable', next, resumeDigest }
    }
    requireProof(mode === 'resume' && approval === resumeDigest, 'resume_approval')
    return undefined
  }
}

export function verifyInventory(run: string, attempts: Attempts, inventory: Inventory) {
  const { page, workers } = inventory
  const expected = new Map(
    [...attempts.values()].filter((a) => a.dispatchId).map((a) => [a.taskId, a.dispatchId])
  )
  requireProof(
    Array.isArray(workers) &&
      page?.total === workers.length &&
      page.hasMore === false &&
      page.nextCursor === null &&
      !inventory.partialHostErrors?.length &&
      workers.length === expected.size,
    'dispatch_history'
  )
  for (const row of workers) {
    requireProof(
      row.runId === run &&
        expected.get(row.taskId) === row.dispatchId &&
        expected.has(row.taskId) &&
        ((row.dispatchStatus === 'completed' && row.workerState === 'succeeded') ||
          (row.dispatchStatus === 'dispatched' && row.workerState === 'ready')),
      'dispatch_history'
    )
    expected.delete(row.taskId)
  }
  requireProof(!expected.size, 'dispatch_history')
}
export type { Inventory }
