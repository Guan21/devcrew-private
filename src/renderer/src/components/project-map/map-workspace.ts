import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import { relativePathInsideRoot } from '../../../../shared/cross-platform-path'
import { getActiveSidebarWorkspaceId, parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { resolveWorktreeOperationRoute } from '../../lib/worktree-operation-route'
import { localWorktreeOptions } from '../harness/local-worktree-options'
import type { Worktree } from '../../../../shared/worktree/types'
import type { AppState } from '../../store/types'

export type MapWorkspace = {
  workspaceId: string
  root: string
  excludePaths?: string[]
  instanceId?: string
  harnessTarget?: string
}

export function nestedWorkspacePaths(state: AppState, workspace: MapWorkspace): string[] {
  const paths = new Set<string>()
  for (const tree of state.worktreesByRepo[state.activeRepoId ?? ''] ?? []) {
    if (tree.id !== workspace.workspaceId && relativePathInsideRoot(workspace.root, tree.path)) {
      paths.add(tree.path)
    }
  }
  return [...paths].sort()
}

// The app selector also runs on unrelated store writes.
const targets = new WeakMap<AppState['worktreesByRepo'], Map<string, Worktree | null>>()
function localTargets(trees: AppState['worktreesByRepo']) {
  let index = targets.get(trees)
  if (!index) {
    index = new Map()
    for (const rows of Object.values(trees)) {
      for (const tree of rows) {
        if (tree.identity && !tree.runtimeOwnerEnvironmentId) {
          const key = tree.identity.key
          index.set(key, index.has(key) ? null : tree)
        }
      }
    }
    targets.set(trees, index)
  }
  return index
}

export function harnessMapWorkspace(state: AppState, target: string): Worktree | undefined {
  if (state.settings?.activeRuntimeEnvironmentId || !target.startsWith('identity:wt2:local:')) {
    return
  }
  const tree = localTargets(state.worktreesByRepo).get(target.slice('identity:'.length))
  if (!tree || state.getKnownWorktreeById(tree.id, 'local') !== tree) {
    return
  }
  const repo = state.repos.find((item) => item.id === tree.repoId)
  if (
    !repo ||
    repo.connectionId ||
    getRepoExecutionHostId(repo) !== 'local' ||
    !isLocalRoot(tree.path)
  ) {
    return
  }
  return localWorktreeOptions([tree])[0]?.selector === target ? tree : undefined
}

function isLocalRoot(path: string) {
  return /^(?:\/(?!\/)|[a-z]:[\\/])/i.test(path)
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
  let instanceId: string | undefined
  let harnessTarget: string | undefined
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
    instanceId = tree.instanceId ?? tree.identity?.instanceId
    if (
      tree.identity &&
      tree.id === workspaceId &&
      localTargets(state.worktreesByRepo).get(tree.identity.key) === tree
    ) {
      harnessTarget = localWorktreeOptions([tree])[0]?.selector
    }
  }
  // Do not turn a UNC or WSL workspace into a local background read.
  if (!root || !isLocalRoot(root)) {
    return
  }
  return {
    workspaceId,
    root,
    ...(instanceId ? { instanceId } : {}),
    ...(harnessTarget ? { harnessTarget } : {})
  }
}
