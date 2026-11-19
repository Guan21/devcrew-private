import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'

const MAX_BYTES = 1_048_576
const unavailable = () => new Error('Approved Impact snapshot is unavailable')

/**
 * Reads one immutable export explicitly approved by Main after authenticating its origin.
 * The approval must pin the absolute local path and the expected digest independently of
 * the file. Main must own the containing directory and supply a separate audit path.
 */
export function createMainImpactSnapshotReader(
  approval: Readonly<{ filePath: string; sha256: string }>
) {
  const { filePath, sha256 } = approval
  if (!isAbsolute(filePath) || /^[\\/]{2}/.test(filePath) || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw unavailable()
  }
  return async (signal: AbortSignal): Promise<unknown> => {
    try {
      signal.throwIfAborted()
      const expected = await lstat(filePath)
      if (!expected.isFile() || expected.size < 1 || expected.size > MAX_BYTES) {
        throw unavailable()
      }
      signal.throwIfAborted()
      const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
      const file = await open(filePath, flags)
      try {
        const actual = await file.stat()
        if (
          !actual.isFile() ||
          actual.dev !== expected.dev ||
          actual.ino !== expected.ino ||
          actual.size !== expected.size
        ) {
          throw unavailable()
        }
        const bytes = Buffer.alloc(actual.size + 1)
        let offset = 0
        while (offset < bytes.length) {
          signal.throwIfAborted()
          const result = await file.read(bytes, offset, bytes.length - offset, offset)
          if (result.bytesRead === 0) {
            break
          }
          offset += result.bytesRead
        }
        signal.throwIfAborted()
        const snapshot = bytes.subarray(0, offset)
        if (
          offset !== actual.size ||
          createHash('sha256').update(snapshot).digest('hex') !== sha256
        ) {
          throw unavailable()
        }
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(snapshot)) as unknown
      } finally {
        await file.close()
      }
    } catch {
      // Do not expose the source path, operating-system details, or rejected bytes.
      throw unavailable()
    }
  }
}
