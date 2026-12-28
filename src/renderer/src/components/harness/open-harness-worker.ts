import { useAppStore } from '@/store'
import { activateStructuredAgentSessionById } from '@/lib/structured-agent-session-tab-activation'
import { harnessMapWorkspace } from '../project-map/map-workspace'
import { rememberLiveRun, type LiveRunLink } from './live-run-link'

export function openHarnessWorker(link: LiveRunLink, sessionId: string) {
  const state = useAppStore.getState()
  const tree = harnessMapWorkspace(state, link.target.worktree)
  if (!tree) {
    return false
  }
  const matches = (state: ReturnType<typeof useAppStore.getState>) =>
    harnessMapWorkspace(state, link.target.worktree) === tree &&
    state.unifiedTabsByWorktree[tree.id]?.filter(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    ).length === 1
  if (
    !matches(state) ||
    !state.setActiveWorktree(tree.id, 'local', {
      stateTransition: (current) => ({ activate: matches(current), patch: {} })
    })
  ) {
    return false
  }
  const current = useAppStore.getState()
  if (
    current.activeWorktreeId !== tree.id ||
    !matches(current) ||
    !activateStructuredAgentSessionById({ worktreeId: tree.id, sessionId })
  ) {
    return false
  }
  rememberLiveRun(link)
  current.setActiveView('terminal')
  return true
}
