import type { ContractFile } from './contract-snapshot'
import { joinPath } from '../../lib/path'
import {
  buildExcludePathPrefixes,
  shouldExcludeQuickOpenRelPath,
  shouldIncludeQuickOpenPath
} from '../../../../shared/quick-open-filter'
import { QUICK_OPEN_LISTING_MAX_RESULTS as maxListing } from '../../../../shared/quick-open-listing-limits'
import type { ArchitectureNode } from './architecture-graph'

const maxFiles = 600
const maxBytes = 12 * 1024 * 1024
const maxFileBytes = 384 * 1024

export type ArchitectureScan = {
  surfaces?: ContractFile[]
  nodes: ArchitectureNode[]
  candidates: number
  listingLimited: boolean
}

type Fs = Pick<
  typeof window.api.fs,
  'listFiles' | 'cancelListFiles' | 'readDir' | 'readFile' | 'stat'
>

function sourcePath(path: string, contracts: boolean) {
  return (
    path.length <= 1024 &&
    path.isWellFormed() &&
    path.trim() === path &&
    !/[:\\\p{Cc}\p{Cf}]/u.test(path) &&
    !path.split('/').some((part) => !part || part.startsWith('.') || /[. ]$/.test(part)) &&
    shouldIncludeQuickOpenPath(path) &&
    !/(^|\/)(dist|out|build|coverage|vendor|target)\//i.test(path) &&
    !/\.(min|d)\.[cm]?[jt]sx?$/i.test(path) &&
    (/\.[cm]?[jt]sx?$/i.test(path) || (contracts && /\.sql$/i.test(path)))
  )
}

// The Git fallback for Quick Open can include tracked links. Check every component.
function linkFreePath(root: string, fs: Fs, signal: AbortSignal) {
  const directories = new Map<string, Promise<Map<string, boolean>>>()
  return async (relative: string) => {
    const parts = relative.split('/')
    let dirPath = root
    for (const [i, part] of parts.entries()) {
      signal.throwIfAborted()
      let listing = directories.get(dirPath)
      if (!listing) {
        listing = fs
          .readDir({ dirPath })
          .then(
            (rows) =>
              new Map(
                rows.filter((row) => !row.isSymlink).map((row) => [row.name, row.isDirectory])
              )
          )
        directories.set(dirPath, listing)
      }
      const directory = i < parts.length - 1
      if ((await listing).get(part) !== directory) {
        return false
      }
      dirPath = joinPath(dirPath, part)
    }
    return true
  }
}

export async function scanArchitecture(
  root: string,
  signal: AbortSignal,
  progress: (done: number, total: number) => void,
  {
    priority = '',
    excludePaths,
    contracts = false
  }: { priority?: string; excludePaths?: string[]; contracts?: boolean } = {},
  fs: Fs = window.api.fs,
  createParser = () =>
    new Worker(new URL('./architecture-parser.worker.ts', import.meta.url), { type: 'module' })
): Promise<ArchitectureScan> {
  signal.throwIfAborted()
  const requestToken = crypto.randomUUID()
  const cancel = () => {
    void fs.cancelListFiles({ requestToken }).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const listing = await fs
    .listFiles({ rootPath: root, maxResults: maxListing, requestToken, excludePaths })
    .finally(() => signal.removeEventListener('abort', cancel))
  signal.throwIfAborted()
  const excluded = buildExcludePathPrefixes(root, excludePaths)
  const files = [
    ...new Set(
      listing
        .slice(0, maxListing)
        .filter(
          (path) => sourcePath(path, contracts) && !shouldExcludeQuickOpenRelPath(path, excluded)
        )
    )
  ].sort()
  if (priority) {
    const needle = priority.toLowerCase()
    const rank = (path: string) => Number(path.toLowerCase().includes(needle))
    files.sort((a, b) => rank(b) - rank(a))
  }
  const candidates = files.length
  const listingLimited = listing.length >= maxListing
  if (!candidates) {
    return { nodes: [], candidates, listingLimited, ...(contracts ? { surfaces: [] } : {}) }
  }
  const parser = createParser()
  const safePath = linkFreePath(root, fs, signal)
  const total = Math.min(candidates, maxFiles)
  let remaining = maxBytes
  let done = 0
  let next = 0
  let stopped = false
  async function consume() {
    while (!stopped && next < total && remaining > 0) {
      signal.throwIfAborted()
      const path = files[next++]
      const filePath = joinPath(root, path)
      try {
        if (!(await safePath(path))) {
          continue
        }
        signal.throwIfAborted()
        const stat = await fs.stat({ filePath })
        if (stat.isDirectory || stat.size > maxFileBytes || stat.size > remaining) {
          continue
        }
        remaining -= stat.size
        signal.throwIfAborted()
        const file = await fs.readFile({ filePath })
        if (stopped || signal.aborted || file.isBinary || file.isImage) {
          continue
        }
        const size = new TextEncoder().encode(file.content).length
        if (size > maxFileBytes || size > remaining + stat.size) {
          continue
        }
        remaining -= Math.max(0, size - stat.size)
        parser.postMessage({ path, content: file.content, contracts })
      } catch {
        // Files can disappear or become unreadable while the workspace is changing.
        signal.throwIfAborted()
      } finally {
        if (!stopped && !signal.aborted && ++done % 16 === 0) {
          progress(done, total)
        }
      }
    }
  }

  let abort = () => {}
  try {
    return await new Promise<ArchitectureScan>((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      parser.onerror = parser.onmessageerror = () =>
        reject(new Error('Architecture parser unavailable'))
      parser.onmessage = ({ data }) =>
        resolve({
          nodes: data.nodes,
          candidates,
          listingLimited,
          ...(contracts ? { surfaces: data.surfaces } : {})
        })
      progress(0, total)
      void Promise.all(Array.from({ length: 4 }, consume))
        .then(() => {
          if (!stopped) {
            parser.postMessage(null)
          }
        })
        .catch(reject)
    })
  } finally {
    stopped = true
    signal.removeEventListener('abort', abort)
    parser.terminate()
  }
}
