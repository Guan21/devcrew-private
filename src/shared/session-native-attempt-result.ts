export type SessionNativeAttemptIdentity = Readonly<{
  projectId: string
  workspaceId: string
  runId: string
  taskId: string
  attemptId: string
  authorizationEpoch: string
  authorizationSessionId: string
  grantId: string
  agentInstanceId: string
  generation: number
  requestId: string
}>

export type SessionNativeProviderTurn = Readonly<{
  provider: 'codex'
  providerSessionId: string
  providerThreadId: string
  providerTurnId: string
}>

export type SessionNativeAttemptSnapshot = SessionNativeAttemptIdentity &
  SessionNativeProviderTurn &
  Readonly<{
    event: 'turn/completed'
    source: 'main-owned-provider'
    terminalState: 'succeeded' | 'failed'
    observedAt: number
    receivedAt: number
    result: string
    resultSha256: string
  }>

export type SessionNativeAttemptSelector = {
  projectId: string
  workspaceId: string
  attemptId: string
}

export type SessionNativeAttemptResult =
  | { availability: 'NOT_PROVEN'; reason: string }
  | { availability: 'PROVEN'; snapshot: SessionNativeAttemptSnapshot }
