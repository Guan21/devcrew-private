import { randomUUID } from 'node:crypto'
import { readSessionNativeAttestationFailure } from './session-native-launch-contract'
import type {
  SessionNativeOperationResult,
  SessionNativeOperationState
} from '../../shared/session-native-execution'
import type { SessionNativeOperationController } from './session-native-operation-contracts'
import { createSessionNativeStructuredLedger } from './session-native-structured-ledger'
import { createSessionNativeStructuredTransport } from './session-native-structured-transport'
import { createSessionNativeAttemptCompletion } from './session-native-attempt-completion'
import {
  sessionNativeStructuredOperationSnapshot,
  canAuthorizeSessionNativeStructuredOperation,
  sessionNativeStructuredPrompt,
  confirmSessionNativeStructuredPrompt,
  createSessionNativeStructuredCurrent,
  retireSessionNativeStructuredOperation,
  recordSessionNativeStructuredOperation,
  createSessionNativeAuditRecorder,
  type SessionNativeStructuredOperationState as Operation,
  type SessionNativeStructuredOperationDependencies
} from './session-native-structured-operation-state'

// Main owns both the installed Personal and development QA compositions.
export function createSessionNativeStructuredOperation(
  d: SessionNativeStructuredOperationDependencies
): SessionNativeOperationController {
  let operation: Operation | undefined
  let disposed = false,
    generation = 0
  const used = new Set<string>(),
    listeners = new Set<() => void>()
  const now = d.now ?? (() => performance.now())
  const notify = () => {
    if (operation) {
      record(operation)
    }
    // Normal replies must not invalidate their own pending renderer request.
    if (!operation || !['REVOKED', 'EXPIRED', 'QUARANTINED'].includes(operation.state)) {
      return
    }
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        /* Display only. */
      }
    }
  }
  const blocked = (reason: string): SessionNativeOperationResult => ({
    availability: 'NOT_PROVEN',
    state: 'BLOCKED',
    reason
  })
  const live = createSessionNativeStructuredCurrent(
    d,
    () => operation,
    () => disposed,
    now
  )
  const snapshot = (op: Operation) => sessionNativeStructuredOperationSnapshot(op, now)
  const record = (op: Operation) => recordSessionNativeStructuredOperation(op, d.recordEvidence)
  const retire = (op: Operation, state: SessionNativeOperationState, reason: string) =>
    retireSessionNativeStructuredOperation(op, state, reason, notify)
  const check = (op: Operation) => {
    if (!live(op)) {
      retire(op, now() >= op.proof.expiresAt ? 'EXPIRED' : 'REVOKED', 'AUTHORIZATION_CHANGED')
      throw new Error('STRUCTURED_OPERATION_REVOKED')
    }
  }
  const unsubscribe = d.source.subscribe(() => {
    if (operation) {
      retire(operation, 'REVOKED', 'GRANT_REVOKED')
    }
  })
  const timer = setInterval(() => {
    if (operation && !operation.abort.signal.aborted && !live(operation)) {
      retire(
        operation,
        now() >= operation.proof.expiresAt ? 'EXPIRED' : 'REVOKED',
        'AUTHORIZATION_CHANGED'
      )
    }
  }, 100)
  timer.unref?.()
  const controller: SessionNativeOperationController = {
    async prepare(scope) {
      if (!controller.canAuthorize() || disposed || !d.enabled()) {
        return blocked('OPERATION_BUSY')
      }
      const prompt = sessionNativeStructuredPrompt(d.personal, scope.prompt)
      if (prompt === null) {
        return blocked('INVALID_PROMPT')
      }
      const proof = d.source.current(scope.workspaceId),
        document = d.document.current()
      if (!proof || !document || proof.projectId !== scope.projectId || now() >= proof.expiresAt) {
        return blocked('AUTHORIZATION_REQUIRED')
      }
      if (used.has(proof.grantId)) {
        return blocked('FRESH_GRANT_REQUIRED')
      }
      const launch = d.readLaunch(proof.canonicalRoot)
      if (!launch || !launch.current()) {
        return blocked('OFFLINE_LAUNCH_UNPROVEN')
      }
      const op: Operation = {
        reference: randomUUID(),
        prompt,
        proof,
        document,
        launch,
        abort: new AbortController(),
        state: 'PREPARING',
        consumed: false,
        pending: true
      }
      operation = op
      used.add(proof.grantId)
      try {
        check(op)
        await confirmSessionNativeStructuredPrompt(d, op, () => check(op))
        if (!(await op.launch.verifyEnvironment())) {
          throw new Error('OFFLINE_ENGINE_UNPROVEN')
        }
        check(op)
        op.ledger = createSessionNativeStructuredLedger(d.db, {
          current: () => live(op, false),
          prompt: op.prompt
        })
        check(op)
        op.state = 'PREPARED'
      } catch (error) {
        retire(op, 'FAILED', error instanceof Error ? error.message : 'PREPARE_FAILED')
      } finally {
        op.pending = false
        notify()
      }
      return snapshot(op)
    },
    async submit(reference) {
      const op = operation
      if (!op || op.reference !== reference) {
        return blocked('INVALID_REFERENCE')
      }
      if (op.consumed) {
        return snapshot(op)
      }
      if (op.state !== 'PREPARED') {
        return blocked('NOT_PREPARED')
      }
      try {
        check(op)
      } catch {
        return snapshot(op)
      }
      op.consumed = true
      op.pending = true
      op.state = 'SUBMITTING'
      try {
        if (!(await op.launch.verifyEnvironment())) {
          throw new Error('OFFLINE_ENGINE_UNPROVEN')
        }
        check(op)
        const attempt = op.ledger!.dispatch(randomUUID(), ++generation)
        op.identity = Object.freeze({
          ...attempt,
          projectId: op.proof.projectId,
          workspaceId: op.proof.workspaceId,
          authorizationEpoch: op.proof.ownershipEpoch,
          authorizationSessionId: op.proof.sessionId,
          grantId: op.proof.grantId
        })
        notify()
        check(op)
        op.owner = (d.createTransport ?? createSessionNativeStructuredTransport)({
          identity: op.identity,
          prompt: op.prompt,
          personal: d.personal,
          readThreadConfig: () => op.launch.readThreadConfig?.() ?? null,
          launch: op.launch.launch,
          signal: op.abort.signal,
          current: () => live(op),
          verifyEnvironment: () => op.launch.verifyEnvironment(),
          recordToolEvidence: createSessionNativeAuditRecorder('offline-tool', d.recordEvidence),
          recordProviderErrorEvidence: createSessionNativeAuditRecorder(
            'provider-error',
            d.recordEvidence
          ),
          onInvalidated: (reason) => {
            if (operation !== op || op.abort.signal.aborted || op.state === 'PROVEN') {
              return
            }
            // An observed exit may retire failure, never authorize execution or results.
            if (reason === 'STRUCTURED_PROVIDER_EXITED' && live(op, false, false)) {
              retire(op, 'FAILED', reason)
              return
            }
            try {
              check(op)
            } catch {
              return
            }
            retire(op, 'FAILED', reason)
          },
          recordRetiredTerminalEvidence: createSessionNativeAuditRecorder(
            'retired-provider-terminal',
            d.recordEvidence
          ),
          acceptsConnection: async (connection) => {
            const accepted = await op.launch.acceptsConnection(connection)
            if (!accepted) {
              d.recordEvidence?.({
                version: 3,
                transport: 'app-server',
                kind: 'child-attestation',
                decision: 'DENY',
                reason:
                  readSessionNativeAttestationFailure(op.launch.readAttestationFailure?.()) ??
                  'ATTESTATION_REASON_UNAVAILABLE',
                identity: op.identity
              })
            }
            check(op)
            if (accepted) {
              op.child = op.launch.readChildEvidence()
            }
            notify()
            check(op)
            return accepted
          }
        })
        await op.owner.start()
        check(op)
        op.child ??= op.launch.readChildEvidence()
        const binding = op.owner.bind(op.identity)
        if (!binding) {
          throw new Error('STRUCTURED_TURN_BINDING_UNPROVEN')
        }
        op.providerTurn = {
          providerSessionId: binding.providerSessionId,
          providerThreadId: binding.providerThreadId,
          providerTurnId: binding.providerTurnId
        }
        op.state = 'OBSERVING'
        notify()
        check(op)
        let wake: () => void = () => {}
        let persisted = false
        const completed = new Promise<void>((resolve) => {
          wake = resolve
          op.wake = resolve
        })
        const completion = createSessionNativeAttemptCompletion({
          store: d.results,
          source: op.owner,
          finalize: (value) => {
            try {
              return op.ledger!.finalize(d.results, value)
            } catch (error) {
              retire(op, 'QUARANTINED', 'COMMIT_OUTCOME_UNKNOWN')
              throw error
            }
          },
          changed: () => {
            persisted = true
            op.state = 'PROVEN'
            wake()
            notify()
          }
        })
        op.stop = completion.track(op.identity, () => live(op))
        const timeout = setTimeout(wake, Math.max(1, op.proof.expiresAt - now()))
        try {
          await completed
        } finally {
          clearTimeout(timeout)
          op.wake = undefined
          op.stop?.()
        }
        check(op)
        if (!persisted) {
          throw new Error('STRUCTURED_COMPLETION_UNPROVEN')
        }
        if (!(await op.owner.close())) {
          op.state = 'QUARANTINED'
          op.reason = 'CHILD_EXIT_UNVERIFIABLE'
        }
      } catch (error) {
        if (!op.abort.signal.aborted) {
          retire(
            op,
            'FAILED',
            error instanceof Error ? error.message : 'STRUCTURED_OPERATION_FAILED'
          )
        }
      } finally {
        op.pending = false
        notify()
      }
      return snapshot(op)
    },
    read(projectId) {
      const op = operation
      if (!op || op.proof.projectId !== projectId) {
        return null
      }
      if (!op.abort.signal.aborted) {
        try {
          check(op)
        } catch {
          /* Return retired state. */
        }
      }
      return snapshot(op)
    },
    revoke() {
      if (operation) {
        retire(operation, 'REVOKED', 'REVOKED')
      }
    },
    canAuthorize: () => canAuthorizeSessionNativeStructuredOperation(operation),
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
