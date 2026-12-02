import { randomUUID } from 'node:crypto'
import { createSessionNativeOperationRecord } from './session-native-operation-record'
import { sessionNativeOperationSnapshot } from './session-native-operation-result'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { createSessionNativeOperationPorts } from './session-native-operation-runtime'
import { SessionNativeOperationCommitError } from './session-native-operation-domain'
import type {
  SessionNativeOperation,
  SessionNativeOperationController,
  SessionNativeOperationDependencies
} from './session-native-operation-contracts'
import type { SessionNativeOperationResult } from '../../shared/session-native-execution'

export function attachSessionNativeOperation(
  runtime: OrcaRuntimeService,
  d: SessionNativeOperationDependencies
): SessionNativeOperationController {
  const ports = d.ports ?? createSessionNativeOperationPorts(runtime, undefined, (op) => record(op))
  const now = d.now ?? (() => performance.now())
  let current: SessionNativeOperation | undefined
  let sequence = 0,
    disposed = false
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        /* Display only. */
      }
    }
  }
  const unavailable = (reason: string): SessionNativeOperationResult => ({
    availability: 'NOT_PROVEN',
    state: 'BLOCKED',
    reason
  })
  const snapshot = (op: SessionNativeOperation) => sessionNativeOperationSnapshot(op, now())
  function record(op: SessionNativeOperation) {
    try {
      d.recordEvidence?.(op)
    } catch (error) {
      op.failures.push(error)
      op.state = 'QUARANTINED'
      op.reason ??= 'EVIDENCE_WRITE_FAILED'
      op.abort.abort()
    }
  }
  function retire(op: SessionNativeOperation) {
    if (op.retired || op.pending) {
      return
    }
    if (op.state === 'QUARANTINED') {
      return
    }
    try {
      const result = ports.retire(op, () => current === op)
      op.retired = result.status
      if (result.status === 'QUARANTINED' || op.uncertainSpawn) {
        op.state = 'QUARANTINED'
      }
      op.effects.push(result.status)
    } catch (error) {
      op.failures.push(error)
      op.state = 'QUARANTINED'
      op.effects.push('CLEANUP_OUTCOME_UNKNOWN')
    }
    op.capture?.dispose()
    record(op)
  }
  function invalidate(
    op: SessionNativeOperation,
    state: 'REVOKED' | 'EXPIRED' | 'FAILED',
    reason: string
  ) {
    if (op.state === 'QUARANTINED') {
      return
    }
    op.state = state
    op.reason ??= reason
    op.abort.abort()
    retire(op)
    if (current === op) {
      notify()
    }
  }
  function check(op: SessionNativeOperation, includeCapture = true) {
    if (current !== op || disposed || op.abort.signal.aborted) {
      throw new Error('OPERATION_RETIRED')
    }
    if (now() >= op.proof.expiresAt) {
      invalidate(op, 'EXPIRED', 'GRANT_EXPIRED')
      throw new Error('GRANT_EXPIRED')
    }
    if (op.consumed && !d.allowSubmit()) {
      invalidate(op, 'FAILED', 'REAL_TURN_NOT_AUTHORIZED')
      throw new Error('REAL_TURN_NOT_AUTHORIZED')
    }
    if (
      !d.enabled() ||
      d.document.current() !== op.document ||
      d.source.current(op.proof.workspaceId) !== op.proof ||
      (op.environmentVerified && !ports.preflight(op)) ||
      (includeCapture && op.capture && !op.capture.checkCapturedCurrent()) ||
      (op.ledger && !ports.checkRecords(op))
    ) {
      invalidate(op, 'REVOKED', 'IDENTITY_CHANGED')
      throw new Error('IDENTITY_CHANGED')
    }
  }
  const stopped = (op: SessionNativeOperation, error: unknown) => {
    op.failures.push(error)
    if (error instanceof SessionNativeOperationCommitError) {
      op.state = 'QUARANTINED'
      op.reason = 'COMMIT_OUTCOME_UNKNOWN'
      op.abort.abort()
      op.effects.push('DB_OUTCOME_UNKNOWN')
    } else if (!op.abort.signal.aborted) {
      invalidate(op, 'FAILED', 'OPERATION_FAILED')
    }
  }
  const unsubscribe = d.source.subscribe(() => {
    if (current) {
      invalidate(current, 'REVOKED', 'GRANT_REVOKED')
    }
  })
  const timer = setInterval(() => {
    if (current && !current.abort.signal.aborted) {
      try {
        check(current)
      } catch {
        /* Already invalidated. */
      }
    }
  }, 100)
  timer.unref?.()
  const controller: SessionNativeOperationController = {
    async prepare(scope) {
      if (disposed || !d.enabled() || !controller.canAuthorize()) {
        return unavailable('OPERATION_BUSY')
      }
      const proof = d.source.current(scope.workspaceId),
        document = d.document.current()
      if (!proof || !document || proof.projectId !== scope.projectId) {
        return unavailable('AUTHORIZATION_REQUIRED')
      }
      if (current?.proof === proof) {
        return unavailable('FRESH_GRANT_REQUIRED')
      }
      const op = createSessionNativeOperationRecord(runtime, {
        sequence: ++sequence,
        document,
        proof
      })
      current = op
      try {
        check(op)
        if (!ports.preflight(op)) {
          op.state = 'BLOCKED'
          op.reason = 'ISOLATED_CHILD_PREFLIGHT_UNPROVEN'
        } else {
          op.environmentVerified = true
          op.capture = ports.reserve(op, () => check(op, false))
          for (const role of ['coordinator', 'agent'] as const) {
            check(op)
            await ports.create(op, role, () => check(op))
            check(op)
          }
          if (!op.capture.checkCurrent()) {
            throw new Error('SPAWN_BINDING_INCOMPLETE')
          }
          op.ledger = ports.createRecords(op, () => check(op))
          check(op)
          await ports.wait(op)
          check(op)
          op.state = 'PREPARED'
        }
      } catch (error) {
        stopped(op, error)
      } finally {
        op.pending = false
        if (op.abort.signal.aborted) {
          retire(op)
        }
        record(op)
      }
      return snapshot(op)
    },
    async submit(reference) {
      const op = current
      if (!op || op.reference !== reference) {
        return unavailable('INVALID_REFERENCE')
      }
      if (op.consumed) {
        return { ...snapshot(op), reason: 'ALREADY_CONSUMED' }
      }
      if (op.state !== 'PREPARED') {
        return unavailable('NOT_PREPARED')
      }
      try {
        check(op)
      } catch {
        return snapshot(op)
      }
      // Consumption precedes every await and is never refunded.
      op.consumed = true
      op.state = 'SUBMITTING'
      op.requestId = randomUUID()
      op.pending = true
      try {
        if (!d.allowSubmit()) {
          invalidate(op, 'FAILED', 'REAL_TURN_NOT_AUTHORIZED')
        } else {
          await ports.wait(op)
          check(op)
          op.ledger = ports.commit(op, () => check(op))
          check(op)
          ports.recordAttempt(op)
          const response = await ports.send(op, {
            beforeWrite: (ptyId) => {
              check(op)
              if (!d.allowSubmit() || ptyId !== op.capture?.identities().agent?.origin.ptyId) {
                throw new Error('WRITE_IDENTITY_CHANGED')
              }
            }
          })
          if (
            response.prompt?.stages.includes('input_accepted') &&
            !op.effects.includes('INPUT_ACCEPTED')
          ) {
            op.effects.push('INPUT_ACCEPTED')
          }
          check(op)
          if (response.prompt?.stages.includes('input_accepted')) {
            op.state = 'INPUT_ACCEPTED'
            op.state = 'OBSERVING'
            await ports.observe(op, response.prompt, () => check(op))
            check(op)
            if (ports.readProof(op.proof.projectId).availability === 'PROVEN') {
              op.state = 'PROVEN'
            }
          }
        }
      } catch (error) {
        stopped(op, error)
      } finally {
        op.pending = false
        if (op.abort.signal.aborted) {
          retire(op)
        }
        record(op)
      }
      return current === op ? (controller.read(op.proof.projectId) ?? snapshot(op)) : snapshot(op)
    },
    read(projectId) {
      const op = current
      if (!op || op.proof.projectId !== projectId) {
        return null
      }
      if (!op.abort.signal.aborted && op.state !== 'BLOCKED') {
        try {
          check(op)
        } catch {
          /* Return retired snapshot. */
        }
      }
      if (op.state === 'PROVEN') {
        const proof = ports.readProof(projectId)
        if (proof.availability === 'PROVEN') {
          return { ...proof, state: 'PROVEN', operationRef: op.reference }
        }
        invalidate(op, 'REVOKED', 'PROOF_UNAVAILABLE')
      }
      return snapshot(op)
    },
    revoke() {
      if (current) {
        invalidate(current, 'REVOKED', 'REVOKED')
      }
    },
    canAuthorize() {
      return (
        !current ||
        (!current.pending &&
          current.state !== 'QUARANTINED' &&
          (current.state === 'BLOCKED' ||
            (!!current.retired && (ports.resourcesRetired?.(current) ?? true))))
      )
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      controller.revoke()
      disposed = true
      unsubscribe()
      clearInterval(timer)
      listeners.clear()
    }
  }
  return controller
}
