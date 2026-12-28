import type { HarnessManifest } from '../../../../shared/harness/manifest'
import { MAX_RECEIPT_BYTES, reportFromReceipt } from '../../../../shared/harness/report'
import { normalizeBrowserDownloadFilename } from '../../../../shared/browser-download-filename'
import { isHarnessPlacement } from '../../../../shared/harness/preview'
import { getOrcaCliCommandNameForPlatform } from '../../../../shared/orca-cli-command-name'

type CoordinatorInput = {
  manifest: HarnessManifest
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

function summarize(
  manifest: HarnessManifest,
  digest: string,
  receipt: string,
  { status, next }: Record<string, unknown>
): Progress | null {
  if (
    status !== 'paused' &&
    status !== 'running' &&
    status !== 'workers_succeeded' &&
    status !== 'resumable'
  ) {
    return null
  }
  try {
    const { tasks, completed, totalEstimatedUsdCents } = reportFromReceipt(
      { manifest, digest },
      receipt
    )
    if (status === 'running' && !tasks.some((task) => task.state === 'running')) {
      return null
    }
    if (status === 'resumable') {
      const pending = tasks.filter((task) => task.state === 'queued')
      if (pending.length) {
        const definition = manifest.tasks.find((task) => task.id === next)
        const ready = definition
          ? definition.dependsOn.every((id) =>
              tasks.some((task) => task.id === id && task.state === 'succeeded')
            )
          : pending[0].id === next
        if (!ready || !pending.some((task) => task.id === next)) {
          return null
        }
      } else if (next !== 'repair' || tasks.at(-1)?.review?.verdict !== 'repair') {
        return null
      }
    }
    return {
      status,
      completed,
      total: tasks.length,
      ...(totalEstimatedUsdCents === undefined ? {} : { totalEstimatedUsdCents })
    }
  } catch {
    return null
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
  manifest,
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
  if ('effect' in result) {
    return invalid
  }
  const progress = summarize(manifest, digest, receipt, result)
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
  return !('resumeDigest' in result) ? { ...commands, progress } : invalid
}
