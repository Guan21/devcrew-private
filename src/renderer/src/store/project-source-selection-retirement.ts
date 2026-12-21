import { shallow } from 'zustand/vanilla/shallow'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace-scope'
import type { GlobalWindowsRuntimeDefault } from '../../../shared/project-execution-runtime'
import type { AppState } from './types'

type Selection = Readonly<{
  activeRepoId: string | null
  activeWorktreeId: string | null
  activeWorkspaceExecutionHostId: string | null
  activeWorkspaceKey?: string | null
  settings?: {
    activeRuntimeEnvironmentId?: string | null
    localWindowsRuntimeDefault?: GlobalWindowsRuntimeDefault
  } | null
}> &
  Partial<Pick<AppState, 'repos' | 'projects' | 'projectHostSetups' | 'worktreesByRepo'>>
// Compare only source-relevant fields when an immutable catalog slice changes.
function catalogScope(state: Selection, id: string) {
  return [
    ...(state.repos ?? [])
      .filter((r) => r.id === id)
      .flatMap((r) => [
        r.id,
        r.path,
        r.displayName,
        r.kind,
        r.executionHostId,
        r.connectionId,
        r.gitRemoteIdentity?.canonicalKey,
        r.gitRemoteIdentity?.remoteName,
        r.gitRemoteIdentity?.remoteUrl
      ]),
    ...(state.projects ?? [])
      .filter((p) => p.sourceRepoIds.includes(id))
      .flatMap((p) => [
        p.id,
        p.displayName,
        p.providerIdentity?.host,
        p.providerIdentity?.owner,
        p.providerIdentity?.repo,
        p.localWindowsRuntimePreference?.kind,
        p.localWindowsRuntimePreference?.kind === 'wsl'
          ? p.localWindowsRuntimePreference.distro
          : null
      ]),
    ...(state.projectHostSetups ?? [])
      .filter((s) => s.repoId === id)
      .flatMap((s) => [
        s.id,
        s.projectId,
        s.hostId,
        s.path,
        s.executionHostId,
        s.connectionId,
        s.runtimeOwnerEnvironmentId,
        s.setupState
      ])
  ]
}

function checkoutScope(rows: Selection['worktreesByRepo'], id: string, treeId: string) {
  return (rows?.[id] ?? [])
    .filter((t) => t.id === treeId)
    .flatMap((t) => [
      t.repoId,
      t.projectId,
      t.projectHostSetupId,
      t.hostId,
      t.instanceId,
      t.identity?.key,
      t.identity?.instanceId,
      t.identity?.executionHostId,
      t.runtimeOwnerEnvironmentId,
      t.path,
      t.branch,
      t.head,
      t.linkedPR
    ])
}

function bindingChanged(state: Selection, previous: Selection) {
  const id = state.activeRepoId
  if (!id) {
    return false
  }
  if (
    (state.repos !== previous.repos ||
      state.projects !== previous.projects ||
      state.projectHostSetups !== previous.projectHostSetups) &&
    !shallow(catalogScope(state, id), catalogScope(previous, id))
  ) {
    return true
  }
  if (state.worktreesByRepo?.[id] === previous.worktreesByRepo?.[id]) {
    return false
  }
  const treeId = getActiveSidebarWorkspaceId(
    state.activeWorkspaceKey ?? null,
    state.activeWorktreeId
  )
  return (
    !!treeId &&
    !shallow(
      checkoutScope(state.worktreesByRepo, id, treeId),
      checkoutScope(previous.worktreesByRepo, id, treeId)
    )
  )
}

/** UI changes can revoke Main scope, but cannot establish or restore it. */
export function installProjectSourceSelectionRetirement<State extends Selection>(
  store: { subscribe(listener: (state: State, previous: State) => void): () => void },
  clear: () => void
): () => void {
  return store.subscribe((state, previous) => {
    if (
      state.activeRepoId !== previous.activeRepoId ||
      state.activeWorktreeId !== previous.activeWorktreeId ||
      state.activeWorkspaceExecutionHostId !== previous.activeWorkspaceExecutionHostId ||
      state.activeWorkspaceKey !== previous.activeWorkspaceKey ||
      state.settings?.activeRuntimeEnvironmentId !==
        previous.settings?.activeRuntimeEnvironmentId ||
      !shallow(
        state.settings?.localWindowsRuntimeDefault,
        previous.settings?.localWindowsRuntimeDefault
      ) ||
      bindingChanged(state, previous)
    ) {
      clear()
    }
  })
}
