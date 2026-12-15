import { z } from 'zod'
import { MAX_RECEIPT_BYTES } from '../../../../shared/harness/report'
import { normalizeBrowserDownloadFilename } from '../../../../shared/browser-download-filename'
import { isHarnessPlacement } from '../../../../shared/harness/preview'
import { getOrcaCliCommandNameForPlatform } from '../../../../shared/orca-cli-command-name'

type CoordinatorInput = {
  file: string
  digest: string
  run: string
  worktree: string
  parallel: string
  receipt: string
  linux?: boolean
}
type Commands = {
  report: string
  connect: string
  plan: string
  status: string
  approved?: string
  action?: 'supervise' | 'resume'
  invalidReceipt?: boolean
  progress?: Progress
}

type Progress = {
  status: 'paused' | 'running' | 'workers_succeeded' | 'resumable'
  completed: number
  total: number
  totalEstimatedUsdCents?: number
}

const taskReceipt = z.object({
  id: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/),
  taskId: z.string().regex(/^task_[\w-]{1,128}$/),
  dispatchId: z
    .string()
    .regex(/^ctx_[\w-]{1,128}$/)
    .optional(),
  state: z.enum(['queued', 'running', 'succeeded'])
})
const budgetReceipt = z
  .object({
    totalStarts: z.number().int().min(0).max(12).optional(),
    totalEstimatedUsdCents: z.number().int().nonnegative().optional()
  })
  .optional()

function summarize(
  result: Record<string, unknown>,
  budget: z.infer<typeof budgetReceipt>,
  parallel: number
): Progress | null {
  const { tasks, status } = result
  if (
    !Array.isArray(tasks) ||
    tasks.length < 2 ||
    tasks.length > 12 ||
    (status !== 'paused' &&
      status !== 'running' &&
      status !== 'workers_succeeded' &&
      status !== 'resumable')
  ) {
    return null
  }
  const ids = new Set<string>()
  const taskIds = new Set<string>()
  const dispatchIds = new Set<string>()
  const queued = new Set<string>()
  let completed = 0
  for (const item of tasks) {
    const parsed = taskReceipt.safeParse(item)
    if (!parsed.success) {
      return null
    }
    const { id, taskId, dispatchId, state } = parsed.data
    if (ids.has(id) || taskIds.has(taskId)) {
      return null
    }
    ids.add(id)
    taskIds.add(taskId)
    if (state === 'queued') {
      if (dispatchId) {
        return null
      }
      queued.add(id)
    } else {
      if (!dispatchId || dispatchIds.has(dispatchId)) {
        return null
      }
      dispatchIds.add(dispatchId)
      if (state === 'succeeded') {
        completed++
      }
    }
  }
  const active = dispatchIds.size - completed
  if (
    (status === 'running' ? active === 0 : active !== 0) ||
    active > parallel ||
    (status === 'workers_succeeded' && completed !== tasks.length) ||
    (budget?.totalStarts !== undefined && budget.totalStarts !== dispatchIds.size)
  ) {
    return null
  }
  if (
    status === 'resumable' &&
    (queued.size
      ? typeof result.next !== 'string' || !queued.has(result.next)
      : result.next !== 'repair')
  ) {
    return null
  }
  const totalEstimatedUsdCents = budget?.totalEstimatedUsdCents
  return {
    status,
    completed,
    total: tasks.length,
    ...(totalEstimatedUsdCents === undefined ? {} : { totalEstimatedUsdCents })
  }
}

function isDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readReceipt(text: string) {
  if (
    text.length > MAX_RECEIPT_BYTES ||
    new TextEncoder().encode(text).length > MAX_RECEIPT_BYTES
  ) {
    return null
  }
  try {
    const envelope: unknown = JSON.parse(text)
    return isRecord(envelope) && envelope.ok === true && isRecord(envelope.result)
      ? envelope.result
      : null
  } catch {
    return null
  }
}

export function isCoordinatorFile(file: string) {
  return (
    /^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,249}\.json$/i.test(file) &&
    normalizeBrowserDownloadFilename(file, 'win32') === file
  )
}

export function runInput(text: string) {
  const value = text.trim()
  if (!value.startsWith('{')) {
    return value
  }
  const row = readReceipt(value)?.run
  return isRecord(row) &&
    row.legacy === 0 &&
    typeof row.consumer_generation === 'number' &&
    Number.isSafeInteger(row.consumer_generation) &&
    row.consumer_generation >= 0 &&
    typeof row.id === 'string' &&
    /^run_[\w-]{1,120}$/.test(row.id)
    ? row.id
    : ''
}

export function coordinatorCommands({
  file,
  digest,
  run,
  worktree,
  parallel,
  receipt,
  linux = false
}: CoordinatorInput): Commands | null {
  if (
    !isCoordinatorFile(file) ||
    !isDigest(digest) ||
    !isHarnessPlacement(run, worktree, parallel)
  ) {
    return null
  }
  const checkpoint = `devcrew-${run}`
  const cli = linux ? getOrcaCliCommandNameForPlatform('linux') : 'orca'
  const args = `--file ${file} --run ${run} --worktree ${worktree} --max-parallel ${parallel} --checkpoint ${checkpoint}`
  const commands = {
    report: `${cli} harness report ${args}`,
    connect: `${cli} harness connect ${args} --digest ${digest} --json`,
    plan: `${cli} harness plan ${args} --json`,
    status: `${cli} harness status ${args} --json`
  }
  if (!receipt) {
    return commands
  }
  const invalid = { ...commands, invalidReceipt: true }
  const result = readReceipt(receipt)
  if (
    !result ||
    result.digest !== digest ||
    result.run !== run ||
    result.worktree !== worktree ||
    result.maxParallel !== Number(parallel) ||
    !isDigest(result.executionDigest) ||
    'pauseAfter' in result
  ) {
    return invalid
  }
  // A pasted receipt only suggests a command. The coordinator must verify approval again.
  if (
    result.effect === 'preview' &&
    !('status' in result) &&
    !('resumeDigest' in result) &&
    result.workersStarted === 0 &&
    typeof result.checkpoint === 'string' &&
    result.checkpoint.split(/[\\/]/).at(-1) === checkpoint
  ) {
    return {
      ...commands,
      action: 'supervise',
      approved: `${cli} harness supervise ${args} --approve ${result.executionDigest} --json`
    }
  }
  const budget = budgetReceipt.safeParse(result.budget)
  if ('effect' in result || !budget.success) {
    return invalid
  }
  const progress = summarize(result, budget.data, Number(parallel))
  if (progress === null) {
    return invalid
  }
  if (result.status === 'resumable') {
    if (!isDigest(result.resumeDigest)) {
      return invalid
    }
    return {
      ...commands,
      progress,
      action: 'resume',
      approved: `${cli} harness resume ${args} --approve ${result.resumeDigest} --json`
    }
  }
  return progress && !('resumeDigest' in result) ? { ...commands, progress } : invalid
}
