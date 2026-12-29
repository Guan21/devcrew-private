import { removeLocalAgentContextEntry } from './local-agent-context-eviction'
import type { AppState } from '../types'
import type {
  PathSource,
  ShellHydrationFailureReason
} from '../../../../shared/shell-path-hydration-types'
import type { TuiAgent } from '../../../../shared/tui-agent'

export type LocalAgentDetectionIssue = 'failed' | 'cached' | 'partial'

export type LocalDetectedAgentState = {
  localAgentDetectionIssueByContext: Record<string, LocalAgentDetectionIssue>
  detectedAgentIds: TuiAgent[] | null
  isDetectingAgents: boolean
  isRefreshingAgents: boolean
  localDetectedAgentIdsByContext: Record<string, TuiAgent[] | null>
  isDetectingLocalAgentsByContext: Record<string, boolean>
  isRefreshingLocalAgentsByContext: Record<string, boolean>
  pathSource: PathSource | null
  pathFailureReason: ShellHydrationFailureReason | null
  ensureDetectedAgents: (worktreeId?: string | null) => Promise<TuiAgent[]>
  refreshDetectedAgents: (worktreeId?: string | null) => Promise<TuiAgent[]>
  clearLocalDetectedAgentContextsForProjects: (projectIds: readonly string[]) => void
  clearLocalDetectedAgents: () => void
}

export function createEmptyLocalDetectedAgentState(): Pick<
  AppState,
  | 'detectedAgentIds'
  | 'isDetectingAgents'
  | 'isRefreshingAgents'
  | 'localAgentDetectionIssueByContext'
  | 'localDetectedAgentIdsByContext'
  | 'isDetectingLocalAgentsByContext'
  | 'isRefreshingLocalAgentsByContext'
  | 'pathSource'
  | 'pathFailureReason'
> {
  return {
    detectedAgentIds: null,
    isDetectingAgents: false,
    isRefreshingAgents: false,
    localAgentDetectionIssueByContext: {},
    localDetectedAgentIdsByContext: {},
    isDetectingLocalAgentsByContext: {},
    isRefreshingLocalAgentsByContext: {},
    pathSource: null,
    pathFailureReason: null
  }
}

export function localAgentDetectionPatch(
  state: LocalDetectedAgentState,
  contextKey: string,
  ids: TuiAgent[],
  issue?: LocalAgentDetectionIssue
): Pick<
  LocalDetectedAgentState,
  'localAgentDetectionIssueByContext' | 'localDetectedAgentIdsByContext'
> {
  const issues = state.localAgentDetectionIssueByContext
  return {
    localDetectedAgentIdsByContext: { ...state.localDetectedAgentIdsByContext, [contextKey]: ids },
    localAgentDetectionIssueByContext: issue
      ? { ...issues, [contextKey]: issue }
      : removeLocalAgentContextEntry(issues, contextKey)
  }
}
