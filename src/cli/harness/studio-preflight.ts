import { createHash } from 'node:crypto'
import {
  type BigIntStats,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync
} from 'node:fs'
import { isAbsolute, join, parse, resolve, sep } from 'node:path'
import { isHarnessPlacement } from '../../shared/harness/preview'
import {
  isStudioModel,
  MAX_STUDIO_BYTES,
  readReviewedRehearsal
} from '../../shared/harness/studio/rehearsal'

export { MAX_STUDIO_BYTES }

export type StudioPreflightInput = {
  rehearsal: string
  run: string
  worktree: string
  pinned: { workspace: string; generation: number; path: string }
  runtimeId: string | undefined
  models: Partial<Record<'codex' | 'claude', string>>
  expectedDigest?: string
}

type Failure =
  | 'invalid_rehearsal'
  | 'invalid_binding'
  | 'invalid_models'
  | 'unsafe_worktree'
  | 'pbi_missing'
  | 'pbi_unverifiable'
  | 'pbi_mismatch'
  | 'binding_changed'

export class StudioPreflightError extends Error {
  constructor(readonly code: Failure) {
    super(code)
  }
}

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function reviewed(text: string) {
  try {
    if (Buffer.byteLength(text) <= MAX_STUDIO_BYTES) {
      const review = readReviewedRehearsal(text)
      if (
        review.issues.some((issue) => issue.code === 'design-approval' && issue.severity === 'wait')
      ) {
        return review
      }
    }
  } catch {
    // Parsing failures may include private input.
  }
  throw new StudioPreflightError('invalid_rehearsal')
}

function directoryIdentity(path: string) {
  try {
    if (!isAbsolute(path) || path.startsWith('//') || path === parse(path).root) {
      throw new StudioPreflightError('unsafe_worktree')
    }
    const native = process.platform === 'win32' ? path.replaceAll('/', sep) : path
    if (
      process.platform === 'win32' &&
      (!/^[A-Za-z]:\\/.test(native) || native.slice(2).includes(':'))
    ) {
      throw new StudioPreflightError('unsafe_worktree')
    }
    if (resolve(native) !== native) {
      throw new StudioPreflightError('unsafe_worktree')
    }
    let current = parse(native).root
    const chain: [string, string][] = []
    for (const segment of native.slice(current.length).split(sep)) {
      if (process.platform === 'win32' && /[. ]$/.test(segment)) {
        throw new StudioPreflightError('unsafe_worktree')
      }
      current = join(current, segment)
      const stat = lstatSync(current, { bigint: true })
      if (!stat.isDirectory() || stat.isSymbolicLink() || !stat.ino) {
        throw new StudioPreflightError('unsafe_worktree')
      }
      chain.push([String(stat.dev), String(stat.ino)])
    }
    if (realpathSync.native(native) === native) {
      return digest([native, chain])
    }
  } catch {
    // Missing directories and uncertain path components cannot identify the pinned checkout.
  }
  throw new StudioPreflightError('unsafe_worktree')
}

function verifyInput(path: string, input: string) {
  const file = join(path, 'PBI.md')
  try {
    const before = lstatSync(file, { bigint: true, throwIfNoEntry: false })
    if (!before) {
      throw new StudioPreflightError('pbi_missing')
    }
    if (
      !before.isFile() ||
      before.nlink !== 1n ||
      !before.ino ||
      realpathSync.native(file) !== file
    ) {
      throw new StudioPreflightError('pbi_unverifiable')
    }
    const expected = Buffer.from(input)
    if (BigInt(expected.length) !== before.size) {
      throw new StudioPreflightError('pbi_mismatch')
    }
    const fd = openSync(
      file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
    )
    try {
      const check = (stat: BigIntStats) => {
        if (
          stat.dev !== before.dev ||
          stat.ino !== before.ino ||
          stat.size !== before.size ||
          stat.mtimeNs !== before.mtimeNs ||
          stat.ctimeNs !== before.ctimeNs ||
          stat.nlink !== 1n
        ) {
          throw new StudioPreflightError('pbi_unverifiable')
        }
      }
      check(fstatSync(fd, { bigint: true }))
      const bytes = Buffer.alloc(expected.length + 1)
      let size = 0
      while (size < bytes.length) {
        const n = readSync(fd, bytes, size, bytes.length - size, null)
        if (!n) {
          break
        }
        size += n
      }
      check(fstatSync(fd, { bigint: true }))
      check(lstatSync(file, { bigint: true }))
      if (!bytes.subarray(0, size).equals(expected)) {
        throw new StudioPreflightError('pbi_mismatch')
      }
      return createHash('sha256').update(expected).digest('hex')
    } finally {
      closeSync(fd)
    }
  } catch (error) {
    if (error instanceof StudioPreflightError) {
      throw error
    }
    throw new StudioPreflightError('pbi_unverifiable')
  }
}
// An observation for comparison only. A launch would require fresh host and provider proof.
export function studioPreflight({
  rehearsal,
  run,
  worktree,
  pinned,
  runtimeId,
  models,
  expectedDigest
}: StudioPreflightInput) {
  if (
    !isHarnessPlacement(run, worktree, '1') ||
    typeof runtimeId !== 'string' ||
    !runtimeId.trim() ||
    typeof pinned?.workspace !== 'string' ||
    !pinned.workspace.trim() ||
    !Number.isSafeInteger(pinned.generation) ||
    pinned.generation < 0
  ) {
    throw new StudioPreflightError('invalid_binding')
  }
  const { layoutKey: _layoutKey, ...review } = reviewed(rehearsal)
  const { manifest, input, coverage, ruleVersion } = review
  const selections = manifest.tasks.map(({ id, agent }) => {
    const model = models?.[agent]
    if (!isStudioModel(model)) {
      throw new StudioPreflightError('invalid_models')
    }
    return [id, agent, model]
  })
  const checkout = directoryIdentity(pinned.path)
  const pbiDigest = verifyInput(pinned.path, input)
  if (checkout !== directoryIdentity(pinned.path)) {
    throw new StudioPreflightError('unsafe_worktree')
  }
  const summary = {
    version: 1 as const,
    ruleVersion,
    manifestDigest: digest(manifest),
    pbiDigest,
    coverageDigest: digest(coverage),
    reviewDigest: digest(review),
    modelsDigest: digest(selections),
    taskCount: manifest.tasks.length,
    exceptionCount: coverage.filter((row) => row.exception?.trim()).length
  }
  const bindingDigest = digest([
    'studio-preflight-v1',
    summary,
    run,
    worktree,
    runtimeId,
    pinned.workspace,
    pinned.generation,
    checkout
  ])
  if (expectedDigest !== undefined && bindingDigest !== expectedDigest) {
    throw new StudioPreflightError('binding_changed')
  }
  return {
    ...summary,
    bindingDigest,
    effect: 'preflight' as const,
    workersStarted: 0 as const,
    executable: false as const,
    designApproval: 'pending' as const,
    providerEvidence: 'unavailable' as const
  }
}
