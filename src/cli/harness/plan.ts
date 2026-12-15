import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { createHash } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { MAX_HARNESS_BYTES, parseHarness, launchCeiling, type HarnessManifest } from './manifest'
import { previewBudget, defaultMinutes } from './budget'

export function readBoundedFile(cwd: string, file: string) {
  const path = resolve(cwd, file)
  let fd: number | undefined
  try {
    if (process.platform === 'win32' && (path.startsWith('\\\\') || path.slice(2).includes(':'))) {
      throw new Error('Unsafe or unstable harness input')
    }
    const before = lstatSync(path)
    if (!before.isFile() || before.size > MAX_HARNESS_BYTES) {
      throw new Error('Unsafe or unstable harness input')
    }
    fd = openSync(
      path,
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
    )
    const opened = fstatSync(fd)
    if (
      !opened.isFile() ||
      opened.dev !== before.dev ||
      opened.ino !== before.ino ||
      opened.size !== before.size
    ) {
      throw new Error('Unsafe or unstable harness input')
    }
    const bytes = Buffer.alloc(opened.size + 1)
    let size = 0
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null)
      if (!n) {
        break
      }
      size += n
    }
    if (size !== opened.size) {
      throw new Error('Unsafe or unstable harness input')
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))
  } catch {
    throw new Error('Expected a readable regular UTF-8 file up to 64 KiB.')
  } finally {
    if (fd !== undefined) {
      closeSync(fd)
    }
  }
}

export function readHarnessPlan(cwd: string, file: string) {
  const ext = extname(file).toLowerCase()
  if (!['.json', '.yaml', '.yml', '.md', '.markdown'].includes(ext)) {
    throw new Error('Expected a JSON, YAML or Markdown file.')
  }
  const manifest = parseHarness(
    readBoundedFile(cwd, file),
    ext === '.json' ? 'json' : ext === '.md' || ext === '.markdown' ? 'markdown' : 'yaml'
  )
  const tasks = new Map(manifest.tasks.map((task) => [task.id, task]))
  const seen = new Set<string>()
  function visit(task: HarnessManifest['tasks'][number]) {
    if (seen.has(task.id)) {
      return
    }
    for (const id of task.dependsOn) {
      visit(tasks.get(id)!)
    }
    seen.add(task.id)
  }
  manifest.tasks.forEach(visit)
  return {
    manifest,
    digest: createHash('sha256').update(JSON.stringify(manifest)).digest('hex'),
    order: [...seen],
    ...(manifest.limits ? { budget: previewBudget(manifest) } : {}),
    ...(manifest.repair || manifest.limits ? { maxWorkerStarts: launchCeiling(manifest) } : {}),
    workersStarted: 0,
    effect: 'preview' as const
  }
}
export type HarnessPlan = ReturnType<typeof readHarnessPlan>

export function executionTarget({ flags, cwd }: HandlerContext, plan: HarnessPlan) {
  const run = getRequiredStringFlag(flags, 'run')
  const worktree = getRequiredStringFlag(flags, 'worktree')
  const parallel = flags.has('max-parallel') ? getRequiredStringFlag(flags, 'max-parallel') : '1'
  if (
    !/^run_[A-Za-z0-9_-]{1,120}$/.test(run) ||
    !/^identity:wt2:local:[A-Za-z0-9_-]{1,128}$/.test(worktree) ||
    !/^[1-4]$/.test(parallel)
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Expected an explicit Run ID, identity:wt2:local:<instance> and parallelism 1–4.'
    )
  }
  const checkpoint = flags.has('checkpoint')
    ? resolve(cwd, getRequiredStringFlag(flags, 'checkpoint'))
    : undefined
  const pauseAfter = flags.has('pause-after')
    ? getRequiredStringFlag(flags, 'pause-after')
    : undefined
  if (plan.manifest.limits && !checkpoint) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Plans with limits require --checkpoint for supervised recovery.'
    )
  }
  if (
    checkpoint &&
    process.platform === 'win32' &&
    (checkpoint.startsWith('\\\\') || checkpoint.slice(2).includes(':'))
  ) {
    throw new RuntimeClientError('invalid_argument', 'Choose a new local checkpoint directory.')
  }
  if (
    pauseAfter !== undefined &&
    (!checkpoint ||
      !/^[1-9]\d?$/.test(pauseAfter) ||
      Number(pauseAfter) > (plan.maxWorkerStarts ?? plan.order.length))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --checkpoint and a positive pause count within the launch limit.'
    )
  }
  const target = {
    run,
    worktree,
    maxParallel: Number(parallel),
    budgetMs: (plan.manifest.limits?.maxMinutes ?? defaultMinutes) * 60_000,
    ...(checkpoint ? { checkpoint } : {}),
    ...(pauseAfter ? { pauseAfter: Number(pauseAfter) } : {})
  }
  const executionDigest = createHash('sha256')
    .update(JSON.stringify(['supervise-v1', plan.digest, target]))
    .digest('hex')
  return { ...target, executionDigest }
}
export type ExecutionTarget = ReturnType<typeof executionTarget>
