import { createStore } from 'zustand/vanilla'
import { describe, expect, it, vi } from 'vitest'
import { installProjectSourceSelectionRetirement } from './project-source-selection-retirement'
import { createVolatileSelectedPrView } from './project-source-volatile-facts'
import type { SelectedPrViewFacts } from '../../../shared/github/project-source-renderer-view-contract'

function fixture() {
  const store = createStore(() => ({
    activeRepoId: 'A',
    activeWorktreeId: 'worktree-A',
    activeWorkspaceExecutionHostId: 'local',
    unrelated: 0
  }))
  const clear = vi.fn()
  const cleanup = installProjectSourceSelectionRetirement(store, clear)
  return { store, clear, cleanup }
}

describe('renderer selection changes only retire Main selection', () => {
  it.each(['activeRepoId', 'activeWorktreeId', 'activeWorkspaceExecutionHostId'] as const)(
    'synchronously clears on %s changes, including A to B to A',
    (key) => {
      const f = fixture()
      const previous = f.store.getState()[key]
      expect(f.clear).not.toHaveBeenCalled()
      f.store.setState({ [key]: 'B' })
      expect(f.clear).toHaveBeenCalledExactlyOnceWith()
      f.store.setState({ [key]: previous })
      expect(f.clear).toHaveBeenCalledTimes(2)
    }
  )

  it('does not react to unrelated state or identical selection, and cleans up', () => {
    const f = fixture()
    f.store.setState({ unrelated: 1 })
    f.store.setState({ activeRepoId: 'A' })
    expect(f.clear).not.toHaveBeenCalled()
    f.cleanup()
    f.store.setState({ activeRepoId: 'B' })
    expect(f.clear).not.toHaveBeenCalled()
  })

  it('coalesces one atomic scope replacement into one no-argument retirement', () => {
    const f = fixture()
    f.store.setState({ activeRepoId: 'B', activeWorktreeId: 'worktree-B' })
    expect(f.clear).toHaveBeenCalledExactlyOnceWith()
  })
})

function selectedFixture() {
  const tree = {
    id: 'worktree-A',
    repoId: 'A',
    projectId: 'project-A',
    projectHostSetupId: 'setup-A',
    instanceId: 'instance-A',
    hostId: 'local' as const,
    path: '/repo-A',
    head: 'a'.repeat(40),
    linkedPR: 42,
    branch: 'refs/heads/feature',
    isBare: false,
    isMainWorktree: false,
    displayName: 'Demo',
    comment: '',
    linkedIssue: null,
    linkedLinearIssue: null,
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1
  }
  const state = {
    activeRepoId: 'A',
    activeWorktreeId: tree.id,
    activeWorkspaceKey: 'worktree:worktree-A',
    activeWorkspaceExecutionHostId: 'local',
    settings: {
      activeRuntimeEnvironmentId: null as string | null,
      localWindowsRuntimeDefault: { kind: 'windows-host' as const }
    },
    repos: [{ id: 'A', displayName: 'Demo', path: '/repo-A', badgeColor: 'blue', addedAt: 1 }],
    projects: [
      {
        id: tree.projectId,
        displayName: 'Demo',
        sourceRepoIds: ['A'],
        badgeColor: 'blue',
        createdAt: 1,
        updatedAt: 1,
        localWindowsRuntimePreference: { kind: 'inherit-global' as const }
      }
    ],
    projectHostSetups: [
      {
        id: tree.projectHostSetupId,
        projectId: tree.projectId,
        repoId: 'A',
        path: '/repo-A',
        hostId: 'local' as const,
        displayName: 'Demo',
        setupState: 'ready' as const,
        setupMethod: 'legacy-repo' as const,
        createdAt: 1,
        updatedAt: 1
      }
    ],
    worktreesByRepo: { A: [tree] }
  }
  const store = createStore(() => state)
  const clear = vi.fn()
  const cleanup = installProjectSourceSelectionRetirement(store, clear)
  return { state, tree, store, clear, cleanup }
}

describe('same-ID Project Map source retirement', () => {
  it('retires on worktree → folder → worktree even when the old worktree ID is retained', () => {
    const { store, clear, state } = selectedFixture()
    store.setState({ activeWorkspaceKey: 'folder:notes' })
    expect(clear).toHaveBeenCalledExactlyOnceWith()
    store.setState({ activeWorkspaceKey: state.activeWorkspaceKey })
    expect(clear).toHaveBeenCalledTimes(2)
  })

  it('retires when the paired runtime changes independently of the execution host', () => {
    const { store, clear, state } = selectedFixture()
    store.setState({ settings: { ...state.settings, activeRuntimeEnvironmentId: 'paired' } })
    store.setState({ settings: state.settings })
    expect(clear).toHaveBeenCalledTimes(2)
  })

  it.each([
    { instanceId: 'replacement' },
    { projectId: 'other' },
    { projectHostSetupId: 'reset' },
    { linkedPR: 24 },
    { branch: 'refs/heads/changed' },
    { head: 'b'.repeat(40) },
    { path: '/new-path' }
  ])('retires on a worktree rebind %#', (change) => {
    const { store, tree, clear } = selectedFixture()
    store.setState({ worktreesByRepo: { A: [{ ...tree, ...change }] } })
    expect(clear).toHaveBeenCalledExactlyOnceWith()
  })

  it('retires on rename, deletion and setup rebind but ignores equivalent catalog refreshes', () => {
    const { store, tree, clear, state } = selectedFixture()
    store.setState(structuredClone(state))
    store.setState({ worktreesByRepo: { A: [{ ...tree }, { ...tree, id: 'inactive-tree' }] } })
    expect(clear).not.toHaveBeenCalled()
    store.setState({ projects: [{ ...state.projects[0]!, displayName: 'Renamed' }] })
    store.setState({ projectHostSetups: [{ ...state.projectHostSetups[0]!, path: '/moved' }] })
    store.setState({ repos: [] })
    expect(clear).toHaveBeenCalledTimes(3)
  })

  it('forgets displayed evidence and denies late facts after an A → folder → A switch', () => {
    const { store, cleanup, state, tree } = selectedFixture()
    cleanup()
    const now = Date.parse('2026-12-20T12:01:00Z')
    const model = createVolatileSelectedPrView(() => now)
    const retire = installProjectSourceSelectionRetirement(store, model.retire)
    const event: SelectedPrViewFacts = {
      revision: 1,
      packet: {
        version: 1,
        projectId: tree.projectId,
        prNumber: 42,
        headSha: tree.head,
        snapshot: {
          version: 1,
          projectId: tree.projectId,
          bindingRevision: 7,
          repository: { id: 2, host: 'github.com', owner: 'Acme', name: 'Demo' },
          fetchedAt: '2026-12-20T12:00:00Z',
          facts: [
            {
              kind: 'pull_request',
              number: 42,
              state: 'open',
              headSha: tree.head,
              updatedAt: '2026-12-20T11:59:00Z'
            },
            { kind: 'commit', sha: tree.head }
          ],
          attestation: 'not_verified_by_projection',
          agentExecution: 'unknown',
          taskCompletion: 'unknown'
        }
      }
    }
    try {
      model.select({ projectId: tree.projectId, repositoryId: 2, bindingRevision: 7, prNumber: 42 })
      expect(model.receive(event)).toBe(true)
      store.setState({ activeWorkspaceKey: 'folder:notes' })
      expect(model.snapshot()).toBeNull()
      store.setState({ activeWorkspaceKey: state.activeWorkspaceKey })
      expect(model.receive({ ...event, revision: 2 })).toBe(false)
      expect(model.snapshot()).toBeNull()
    } finally {
      retire()
      model.dispose()
    }
  })
})
