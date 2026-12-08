import type {
  SessionNativeAttemptResult,
  SessionNativeAttemptSelector
} from './session-native-attempt-result'

export type SessionNativeExecutionResult =
  | { availability: 'NOT_PROVEN' }
  | {
      availability: 'PROVEN'
      evidenceId: string
      snapshotExpiresAt: number
      projectId: string
      workspaceId: string
      runId: string
      taskId: string
      attemptId: string
      agent: 'codex'
      agentInstanceId: string
      requestId: string
    }

export type SessionNativeOperationState =
  | 'PREPARING'
  | 'PREPARED'
  | 'SUBMITTING'
  | 'INPUT_ACCEPTED'
  | 'OBSERVING'
  | 'PROVEN'
  | 'REVOKED'
  | 'EXPIRED'
  | 'FAILED'
  | 'BLOCKED'
  | 'QUARANTINED'

export type SessionNativeOperationResult =
  | {
      availability: 'NOT_PROVEN'
      state: SessionNativeOperationState
      operationRef?: string
      projectId?: string
      workspaceId?: string
      expiresAt?: number
      prompt?: string
      reason?: string
      effects?: string[]
    }
  | (Extract<SessionNativeExecutionResult, { availability: 'PROVEN' }> & {
      state: 'PROVEN'
      operationRef?: string
    })

export type SessionNativeAttemptSummary = Readonly<{
  attemptId: string
  runId: string
  taskId: string
  terminalState: 'succeeded' | 'failed'
  receivedAt: number
}>

export type SessionNativeExecutionApi = {
  listAttempts?: (scope: {
    projectId: string
    workspaceId: string
  }) => Promise<readonly SessionNativeAttemptSummary[]>
  workspaces?: (scope: { projectId: string }) => Promise<readonly { id: string; label: string }[]>
  readAttempt?: (scope: SessionNativeAttemptSelector) => Promise<SessionNativeAttemptResult>
  enabled: () => Promise<boolean>
  authorize: (scope: {
    projectId: string
    workspaceId: string
  }) => Promise<SessionNativeExecutionResult>
  prepare: (scope: {
    projectId: string
    workspaceId: string
    prompt?: string
  }) => Promise<SessionNativeOperationResult>
  submit: (scope: { operationRef: string }) => Promise<SessionNativeOperationResult>
  read: (scope: {
    projectId: string
  }) => Promise<SessionNativeExecutionResult | SessionNativeOperationResult>
  revoke: () => Promise<void>
  onInvalidated: (listener: () => void) => () => void
}
