import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionNativeOperation } from './session-native-operation-contracts'
import { SessionNativeOperationCommitError } from './session-native-operation-domain'

const hash = (value: string) => createHash('sha256').update(value).digest('hex')
type Failure = { kind: string; messageHash?: string; errors?: Failure[] }
function failure(error: unknown, depth = 0): Failure {
  if (!(error instanceof Error)) {
    return { kind: 'non_error' }
  }
  const errors =
    error instanceof AggregateError
      ? error.errors
      : error instanceof SessionNativeOperationCommitError
        ? [error.firstError, error.cleanupError].filter((value) => value !== undefined)
        : []
  return {
    kind: error instanceof AggregateError ? 'aggregate_error' : 'error',
    messageHash: hash(error.message),
    ...(errors.length && depth < 3
      ? {
          errors: errors.slice(0, 4).map((value) => failure(value, depth + 1))
        }
      : {})
  }
}
export function sessionNativeOperationEvidence(op: SessionNativeOperation) {
  return {
    version: 2,
    observedAt: new Date().toISOString(),
    operationHash: hash(op.reference),
    sequence: op.sequence,
    state: op.state,
    reason: op.reason,
    runId: op.ledger?.run.id,
    taskId: op.ledger?.task?.id,
    dispatchId: op.ledger?.dispatch?.id,
    effects: op.effects.slice(0, 32),
    errors: op.failures.slice(0, 8).map((error) => failure(error))
  }
}

export function recordSessionNativeOperationEvidence(
  profile: string,
  op: SessionNativeOperation
): void {
  recordSessionNativeAdmissionEvidence(profile, sessionNativeOperationEvidence(op))
}

export function recordSessionNativeAdmissionEvidence(profile: string, evidence: object): void {
  const directory = join(profile, 'session-native-admission-evidence')
  mkdirSync(directory, { recursive: true })
  writeFileSync(join(directory, `${randomUUID()}.json`), JSON.stringify(evidence, null, 2), {
    encoding: 'utf8',
    flag: 'wx'
  })
}
