import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import { getActiveSidebarWorkspaceId, parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { resolveWorktreeOperationRoute } from '../../lib/worktree-operation-route'
import type { AppState } from '../../store/types'

export type MapWorkspace = { workspaceId: string; root: string; excludePaths?: string[] }

export function nestedWorkspacePaths(state: AppState, workspace: MapWorkspace): string[] {
  const paths = new Set<string>()
  for (const tree of state.worktreesByRepo[state.activeRepoId ?? ''] ?? []) {
    if (tree.id !== workspace.workspaceId && relativePathInsideRoot(workspace.root, tree.path)) {
      paths.add(tree.path)
    }
  }
  return [...paths].sort()
}

export function selectedLocalWorkspace(state: AppState): MapWorkspace | undefined {
  const workspaceId = getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId)
  if (!workspaceId || state.settings?.activeRuntimeEnvironmentId) {
    return
  }
  const route = resolveWorktreeOperationRoute(state, workspaceId)
  if (route?.executionHostId !== 'local' || route.runtimeEnvironmentId) {
    return
  }
  const scope = parseWorkspaceKey(workspaceId)
  let root: string | undefined
  if (scope?.type === 'folder') {
    const folders = state.folderWorkspaces.filter(
      (folder) =>
        folder.id === scope.folderWorkspaceId &&
        !folder.connectionId &&
        (!folder.executionHostId || folder.executionHostId === 'local')
    )
    if (folders.length === 1) {
      root = folders[0].folderPath
    }
  } else {
    const tree = state.getKnownWorktreeById(workspaceId, 'local')
    if (
      !tree ||
      tree.repoId !== state.activeRepoId ||
      tree.runtimeOwnerEnvironmentId ||
      (tree.hostId && tree.hostId !== 'local')
    ) {
      return
    }
    const repo = state.repos.find(
      (row) => row.id === tree.repoId && getRepoExecutionHostId(row) === 'local'
    )
    if (!repo || repo.connectionId) {
      return
    }
    root = tree.path
  }
  // Do not turn a UNC or WSL workspace into a local background read.
  if (!root || !/^(?:\/(?!\/)|[a-z]:[\\/])/i.test(root)) {
    return
  }
  return { workspaceId, root }
}
