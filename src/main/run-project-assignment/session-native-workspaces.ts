import { splitWorktreeId } from '../../shared/worktree/id'
import { mainProcessState as state } from '../startup/main-process-state'
import { eligibleAssignmentProjects } from './project-eligibility'

export function listSessionNativeWorkspaces(projectId: string): { id: string; label: string }[] {
  const store = state.store,
    runtime = state.runtime
  if (
    !store ||
    !runtime ||
    !eligibleAssignmentProjects(
      {
        projects: store.getProjects(),
        setups: store.getProjectHostSetups(),
        repos: store.getRepos()
      },
      store.getSettings().localWindowsRuntimeDefault,
      process.platform
    ).some((project) => project.id === projectId)
  ) {
    return []
  }
  return Object.keys(store.getAllWorktreeMetaForHost('local'))
    .flatMap((id) => {
      const parsed = splitWorktreeId(id),
        meta = store.getUnambiguousWorktreeMetaForHost(id, 'local')
      return parsed &&
        meta?.instanceId &&
        meta.projectId === projectId &&
        meta.projectHostSetupId &&
        meta.hostId === 'local' &&
        runtime.getWorkspaceSessionHostIdForWorktree(id) === 'local'
        ? [{ id, label: parsed.worktreePath }]
        : []
    })
    .slice(0, 100)
    .sort((a, b) => a.label.localeCompare(b.label))
}
