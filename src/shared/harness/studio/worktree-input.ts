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
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'
import { MAX_HARNESS_BYTES } from '../manifest'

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
      return createHash('sha256')
        .update(JSON.stringify([native, chain]))
        .digest('hex')
    }
  } catch {
    // Missing directories and uncertain path components cannot identify the pinned checkout.
  }
  throw new StudioPreflightError('unsafe_worktree')
}

function verifyInput(file: string, expected: Buffer | undefined, maxBytes: number) {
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
    if (before.size > maxBytes || (expected && BigInt(expected.length) !== before.size)) {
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
      const bytes = Buffer.alloc(Number(before.size) + 1)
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
      if (BigInt(size) !== before.size || (expected && !bytes.subarray(0, size).equals(expected))) {
        throw new StudioPreflightError('pbi_mismatch')
      }
      return createHash('sha256').update(bytes.subarray(0, size)).digest('hex')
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
export function inspectStudioInput(path: string, input?: string) {
  const checkout = directoryIdentity(path)
  const pbiDigest = verifyInput(
    join(path, 'PBI.md'),
    input === undefined ? undefined : Buffer.from(input),
    MAX_HARNESS_BYTES
  )
  if (checkout !== directoryIdentity(path)) {
    throw new StudioPreflightError('unsafe_worktree')
  }
  return { checkout, pbiDigest }
}

export function candidateFileDigest(path: string, name: string) {
  const segments = name.split('/')
  if (
    name.length > 240 ||
    segments.some(
      (segment) =>
        !segment ||
        /[<>:"\\|?*\p{Cc}\p{Cf}]/u.test(segment) ||
        /[. ]$/.test(segment) ||
        /^(?:\.git|con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(segment)
    )
  ) {
    throw new StudioPreflightError('unsafe_worktree')
  }
  const file = join(path, ...segments)
  const parent = dirname(file)
  const identity = directoryIdentity(parent)
  const digest = verifyInput(file, undefined, 2 * 1024 * 1024)
  if (identity !== directoryIdentity(parent)) {
    throw new StudioPreflightError('unsafe_worktree')
  }
  return digest
}
