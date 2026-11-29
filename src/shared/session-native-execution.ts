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

export type SessionNativeExecutionApi = {
  enabled: () => Promise<boolean>
  authorize: (scope: {
    projectId: string
    workspaceId: string
  }) => Promise<SessionNativeExecutionResult>
  read: (scope: { projectId: string }) => Promise<SessionNativeExecutionResult>
  revoke: () => Promise<void>
  onInvalidated: (listener: () => void) => () => void
}
