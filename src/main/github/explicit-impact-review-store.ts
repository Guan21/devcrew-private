import { readFileSync, statSync } from 'node:fs'
import { durableWriteTempPath, writeFileDurableSync } from '../durable-file-write'
import type { ImpactReviewStorage } from '../../shared/change-impact/explicit-impact-review-session'

const MAX_SNAPSHOT_BYTES = 4_000_000

export type MainImpactReviewScope = Readonly<{
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
}>

type StoredSnapshot = Readonly<{
  version: 1
  scope: MainImpactReviewScope
  payload: string
}>

type Options = Readonly<{
  /** An approved Main-owned path in an existing private state directory. */
  filePath: string
  /** Re-read for every operation; undefined means the authority is retired. */
  readScope(): MainImpactReviewScope | undefined
}>

function validIdentity(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value
  )
}

function readScope(value: unknown): MainImpactReviewScope {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Impact review storage scope is invalid')
  }
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).sort().join(',') !==
      'authorizationRevision,producerRevision,projectId,sourceId' ||
    !validIdentity(record.projectId) ||
    !validIdentity(record.sourceId) ||
    !Number.isSafeInteger(record.producerRevision) ||
    (record.producerRevision as number) < 1 ||
    !Number.isSafeInteger(record.authorizationRevision) ||
    (record.authorizationRevision as number) < 1
  ) {
    throw new Error('Impact review storage scope is invalid')
  }
  return Object.freeze({
    projectId: record.projectId,
    sourceId: record.sourceId,
    producerRevision: record.producerRevision as number,
    authorizationRevision: record.authorizationRevision as number
  })
}

function sameScope(left: MainImpactReviewScope, right: MainImpactReviewScope): boolean {
  return (
    left.projectId === right.projectId &&
    left.sourceId === right.sourceId &&
    left.producerRevision === right.producerRevision &&
    left.authorizationRevision === right.authorizationRevision
  )
}

function parseStored(raw: string): StoredSnapshot {
  if (Buffer.byteLength(raw, 'utf8') > MAX_SNAPSHOT_BYTES) {
    throw new Error('Impact review storage snapshot is too large')
  }
  const value = JSON.parse(raw) as unknown
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Impact review storage snapshot is invalid')
  }
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).sort().join(',') !== 'payload,scope,version' ||
    record.version !== 1 ||
    typeof record.payload !== 'string'
  ) {
    throw new Error('Impact review storage snapshot is invalid')
  }
  return { version: 1, scope: readScope(record.scope), payload: record.payload }
}

/**
 * Main-only synchronous adapter for the session's compare-and-swap contract.
 *
 * The owning Main process must serialize access to one instance. The adapter
 * reauthenticates the complete producer/grant binding before every read and
 * immediately before the durable rename. It never creates directories, chooses
 * a global path, migrates another binding, or exposes snapshot bytes over IPC.
 */
export class MainImpactReviewStore implements ImpactReviewStorage {
  constructor(private readonly options: Options) {
    if (!options.filePath) {
      throw new Error('Impact review storage path is unavailable')
    }
  }

  private currentScope(): MainImpactReviewScope {
    const first = readScope(this.options.readScope())
    const second = readScope(this.options.readScope())
    if (!sameScope(first, second)) {
      throw new Error('Impact review storage authorization changed')
    }
    return second
  }

  private readStored(): StoredSnapshot | null {
    try {
      if (statSync(this.options.filePath).size > MAX_SNAPSHOT_BYTES) {
        throw new Error('Impact review storage snapshot is too large')
      }
      return parseStored(readFileSync(this.options.filePath, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null
      }
      throw error
    }
  }

  read(): string | null {
    const scope = this.currentScope()
    const stored = this.readStored()
    if (!stored) {
      return null
    }
    if (!sameScope(stored.scope, scope)) {
      throw new Error('Impact review storage binding changed')
    }
    return stored.payload
  }

  compareAndSwap(expected: string | null, next: string): boolean {
    if (Buffer.byteLength(next, 'utf8') > MAX_SNAPSHOT_BYTES) {
      throw new Error('Impact review storage snapshot is too large')
    }
    const scope = this.currentScope()
    const stored = this.readStored()
    if (stored && !sameScope(stored.scope, scope)) {
      throw new Error('Impact review storage binding changed')
    }
    if ((stored?.payload ?? null) !== expected) {
      return false
    }
    const finalScope = this.currentScope()
    if (!sameScope(scope, finalScope)) {
      throw new Error('Impact review storage authorization changed')
    }
    const payload = JSON.stringify({ version: 1, scope: finalScope, payload: next })
    if (Buffer.byteLength(payload, 'utf8') > MAX_SNAPSHOT_BYTES) {
      throw new Error('Impact review storage snapshot is too large')
    }
    writeFileDurableSync(
      durableWriteTempPath(this.options.filePath),
      this.options.filePath,
      payload
    )
    return true
  }
}
