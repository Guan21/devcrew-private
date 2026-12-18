import type { LocalRunRecords, LocalRunRecordsScope } from './local-run-records'

export type RunExecutionIdentity = {
  availability: 'unavailable'
  reason: 'missing_native_admission' | 'missing_authorized_project_root'
}

export type RunAssignmentView = {
  runId: string
  projectId: string | null
  projectLabel: string | null
  revision: number
  status: 'unassigned' | 'user_declared' | 'revoked' | 'needs_reconfirmation'
  provenance: 'user_declared'
  trustedExecution: 'unavailable'
  executionIdentity?: RunExecutionIdentity
}

export type RunAssignmentSelection = {
  selectionId: string
  view: RunAssignmentView
}

export type RunAssignmentOptions = {
  enabled: boolean
  profile: 'isolated-development' | 'personal'
  runs: { id: string }[]
  projects: { id: string; label: string }[]
}

export type RunProjectAssignmentApi = {
  records?(scope: LocalRunRecordsScope): Promise<LocalRunRecords>
  onRecordsInvalidated?(listener: () => void): () => void
  options(): Promise<RunAssignmentOptions>
  select(args: { runId: string; projectId: string | null }): Promise<RunAssignmentSelection>
  mutate(args: {
    selectionId: string
    action: 'assign' | 'revoke' | 'clear_history'
  }): Promise<{ status: 'committed' | 'cancelled'; view: RunAssignmentView }>
}
