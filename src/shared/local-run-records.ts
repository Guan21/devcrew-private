export type LocalRunRecordsScope = { projectId: string; runId: string }
export type LocalRunRecords = LocalRunRecordsScope &
  (
    | {
        status: 'unavailable'
        reason: 'scope_changed' | 'reconfirmation_required' | 'source_disabled'
      }
    | { status: 'revoked' }
    | { status: 'error' }
    | {
        status: 'ready'
        revision: number
        association: 'user_declared'
        source: 'committed_local_database'
        taskProjectOwnership: 'unverified'
        agentIdentity: 'unavailable'
        executionIdentity: 'unavailable'
        taskRecords: 'unavailable'
        taskRecordsReason: 'missing_task_project_authority'
      }
  )
