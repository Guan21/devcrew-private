import { createHash } from 'node:crypto'
import type {
  SessionNativeOperationResult,
  SessionNativeOperationState
} from '../../shared/session-native-execution'
import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type {
  SessionProjectProof,
  SessionProjectSource
} from './session-native-execution-contracts'
import type { SessionNativeOfflineLaunch } from './session-native-offline-launch'
import { SESSION_NATIVE_PROMPT } from './session-native-operation-contracts'
import type { createSessionNativeStructuredLedger } from './session-native-structured-ledger'
import type { createSessionNativeStructuredTransport } from './session-native-structured-transport'
import type { SessionNativeAttemptResults } from './session-native-attempt-results'
import { readCodexThreadId, readCodexTurnId } from '../codex/codex-structured-thread-facts'
import { hasConsistentSessionNativeProviderIds } from './session-native-structured-completion'

export function createSessionNativeAuditRecorder(
  kind: 'offline-tool' | 'retired-provider-terminal' | 'provider-error',
  recorder?: (evidence: object) => void
) {
  return (evidence: object) =>
    recorder?.({ version: 3, transport: 'app-server', kind, ...evidence })
}

export function createSessionNativeRetiredTerminalAudit(d: {
  identity: SessionNativeAttemptIdentity
  recordEvidence?: (evidence: object) => void
}) {
  let binding: Readonly<{ threadId: string; turnId: string; pid: number }> | undefined
  let recorded = false
  return {
    bind(threadId: string, turnId: string, pid: number | undefined) {
      if (!binding && pid && pid > 0 && Number.isSafeInteger(pid)) {
        binding = Object.freeze({ threadId, turnId, pid })
      }
    },
    observe(method: string, params: unknown) {
      if (
        method !== 'turn/completed' ||
        !binding ||
        recorded ||
        !d.recordEvidence ||
        !hasConsistentSessionNativeProviderIds(params)
      ) {
        return
      }
      const turn = (params as Record<string, unknown>).turn
      if (
        readCodexThreadId(params) !== binding.threadId ||
        readCodexTurnId(params) !== binding.turnId ||
        !turn ||
        typeof turn !== 'object' ||
        Array.isArray(turn)
      ) {
        return
      }
      const status = (turn as Record<string, unknown>).status
      if (typeof status !== 'string' || !['completed', 'failed', 'interrupted'].includes(status)) {
        return
      }
      recorded = true
      try {
        d.recordEvidence({
          identity: d.identity,
          childPid: binding.pid,
          providerThreadId: binding.threadId,
          providerTurnId: binding.turnId,
          method,
          providerTerminalStatus: status,
          acceptedForResult: false,
          observedAt: new Date().toISOString(),
          observedMonotonicAt: performance.now()
        })
      } catch {
        // Auditing cannot restore retired authority or retry a failed sink.
      }
    }
  }
}

export type SessionNativeStructuredOperationState = {
  reference: string
  readonly prompt: string
  proof: SessionProjectProof
  document: object
  launch: SessionNativeOfflineLaunch
  abort: AbortController
  state: SessionNativeOperationState
  reason?: string
  consumed: boolean
  pending: boolean
  ledger?: ReturnType<typeof createSessionNativeStructuredLedger>
  owner?: ReturnType<typeof createSessionNativeStructuredTransport>
  identity?: SessionNativeAttemptIdentity
  stop?: () => void
  wake?: () => void
  child?: ReturnType<SessionNativeOfflineLaunch['readChildEvidence']>
  providerTurn?: { providerSessionId: string; providerThreadId: string; providerTurnId: string }
}
export type SessionNativeStructuredOperationDependencies = {
  personal?: boolean
  confirmPrompt?(
    details: Readonly<{
      prompt: string
      canonicalRoot: string
      projectId: string
      workspaceId: string
    }>
  ): Promise<boolean>
  db: OrchestrationDb
  results: SessionNativeAttemptResults
  source: SessionProjectSource
  document: { current(): object | null }
  enabled(): boolean
  readLaunch(cwd: string): SessionNativeOfflineLaunch | null
  createTransport?: typeof createSessionNativeStructuredTransport
  now?(): number
  recordEvidence?(evidence: object): void
}

export function sessionNativeStructuredPrompt(
  personal: boolean | undefined,
  input?: string
): string | null {
  const prompt = personal ? input : SESSION_NATIVE_PROMPT
  return typeof prompt === 'string' &&
    prompt.trim() &&
    prompt.length <= 8000 &&
    !prompt.includes('\0')
    ? prompt
    : null
}

export async function confirmSessionNativeStructuredPrompt(
  d: SessionNativeStructuredOperationDependencies,
  op: SessionNativeStructuredOperationState,
  check: () => void
): Promise<void> {
  if (!d.personal) {
    return
  }
  const confirmed = await d.confirmPrompt?.(
    Object.freeze({
      prompt: op.prompt,
      canonicalRoot: op.proof.canonicalRoot,
      projectId: op.proof.projectId,
      workspaceId: op.proof.workspaceId
    })
  )
  check()
  if (confirmed !== true) {
    throw new Error('PROMPT_CONFIRMATION_DECLINED')
  }
}

export function sessionNativeStructuredOperationSnapshot(
  op: SessionNativeStructuredOperationState,
  now: () => number
): SessionNativeOperationResult {
  if (op.state === 'PROVEN' && op.identity) {
    return {
      availability: 'PROVEN',
      state: 'PROVEN',
      operationRef: op.reference,
      evidenceId: op.identity.attemptId,
      snapshotExpiresAt: Date.now() + 500,
      projectId: op.proof.projectId,
      workspaceId: op.proof.workspaceId,
      runId: op.identity.runId,
      taskId: op.identity.taskId,
      attemptId: op.identity.attemptId,
      agent: 'codex',
      agentInstanceId: op.identity.agentInstanceId,
      requestId: op.identity.requestId
    }
  }
  return {
    availability: 'NOT_PROVEN',
    state: op.state,
    operationRef: op.reference,
    projectId: op.proof.projectId,
    workspaceId: op.proof.workspaceId,
    expiresAt: Date.now() + Math.max(0, op.proof.expiresAt - now()),
    prompt: op.prompt,
    ...(op.reason ? { reason: op.reason } : {})
  }
}
export function recordSessionNativeStructuredOperation(
  op: SessionNativeStructuredOperationState,
  recorder?: (evidence: object) => void
) {
  try {
    recorder?.({
      version: 3,
      transport: 'app-server',
      observedAt: new Date().toISOString(),
      observedMonotonicAt: performance.now(),
      operationHash: createHash('sha256').update(op.reference).digest('hex'),
      state: op.state,
      reason: op.reason,
      scope: {
        projectId: op.proof.projectId,
        workspaceId: op.proof.workspaceId,
        authorizationEpoch: op.proof.ownershipEpoch,
        authorizationSessionId: op.proof.sessionId,
        grantId: op.proof.grantId,
        expiresAt: op.proof.expiresAt
      },
      identity: op.identity,
      child: op.child,
      providerTurn: op.providerTurn,
      cleanup: op.owner?.cleanupState()
    })
  } catch {
    op.state = 'QUARANTINED'
    op.reason = 'EVIDENCE_WRITE_FAILED'
    op.abort.abort()
    op.stop?.()
    op.wake?.()
    try {
      op.ledger?.retire(op.reason)
    } catch {
      /* Preserve the evidence failure and quarantine. */
    }
    void op.owner?.close()
  }
}

export function createSessionNativeStructuredCurrent(
  d: SessionNativeStructuredOperationDependencies,
  selected: () => SessionNativeStructuredOperationState | undefined,
  disposed: () => boolean,
  now: () => number
) {
  let lastTime = -Infinity
  return (
    op: SessionNativeStructuredOperationState,
    includeLedger = true,
    includeLaunch = true
  ): boolean => {
    try {
      const time = now()
      if (!Number.isFinite(time) || time < lastTime) {
        return false
      }
      lastTime = time
      return (
        selected() === op &&
        !disposed() &&
        !op.abort.signal.aborted &&
        time < op.proof.expiresAt &&
        d.enabled() &&
        d.document.current() === op.document &&
        d.source.current(op.proof.workspaceId) === op.proof &&
        (!includeLaunch || op.launch.current()) &&
        (!includeLedger || !op.ledger || op.ledger.current())
      )
    } catch {
      return false
    }
  }
}

export function retireSessionNativeStructuredOperation(
  op: SessionNativeStructuredOperationState,
  state: SessionNativeOperationState,
  reason: string,
  notify: () => void
) {
  if (op.abort.signal.aborted) {
    return
  }
  op.state = state
  op.reason = reason
  op.stop?.()
  op.abort.abort()
  op.wake?.()
  try {
    op.ledger?.retire(reason)
  } catch {
    op.state = 'QUARANTINED'
    op.reason = 'COMMIT_OUTCOME_UNKNOWN'
  }
  if (op.owner) {
    void op.owner.close().then((exited) => {
      if (!exited) {
        op.state = 'QUARANTINED'
        op.reason = 'CHILD_EXIT_UNVERIFIABLE'
      }
      notify()
    })
  }
  notify()
}

export function canAuthorizeSessionNativeStructuredOperation(
  op?: SessionNativeStructuredOperationState
): boolean {
  return (
    !op ||
    (!op.pending &&
      op.state !== 'QUARANTINED' &&
      (op.abort.signal.aborted || op.state === 'PROVEN') &&
      (!op.owner || op.owner.cleanupState() === 'exited'))
  )
}
