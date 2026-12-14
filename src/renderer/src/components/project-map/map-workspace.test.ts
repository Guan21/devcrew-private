import { expect, it } from 'vitest'
import type { AppState } from '../../store/types'
import { selectedLocalWorkspace } from './map-workspace'

const tree = { id: 'wt', path: 'E:\\demo', repoId: 'r', hostId: 'local' }
function state(patch: Record<string, unknown> = {}) {
  return {
    activeRepoId: 'r',
    repos: [{ id: 'r', executionHostId: 'local' }],
    activeWorktreeId: 'wt',
    activeWorkspaceKey: 'worktree:wt',
    activeWorkspaceExecutionHostId: 'local',
    getKnownWorktreeById: () => tree,
    ...patch
  } as unknown as AppState
}

it('resolves the local checkout and supports scoped local folders independently of Git', () => {
  expect(selectedLocalWorkspace(state())).toEqual({ workspaceId: 'wt', root: 'E:\\demo' })
  expect(
    selectedLocalWorkspace(
      state({
        activeWorkspaceKey: 'folder:f',
        activeWorktreeId: 'folder:f',
        folderWorkspaces: [{ id: 'f', executionHostId: 'local', folderPath: '/workspace' }]
      })
    )
  ).toEqual({ workspaceId: 'folder:f', root: '/workspace' })
})
it.each([
  { activeRepoId: 'other' },
  { activeWorkspaceExecutionHostId: 'ssh:remote' },
  { settings: { activeRuntimeEnvironmentId: 'paired' } },
  { getKnownWorktreeById: () => ({ ...tree, hostId: 'ssh:remote' }) },
  { getKnownWorktreeById: () => ({ ...tree, runtimeOwnerEnvironmentId: 'runtime' }) },
  { getKnownWorktreeById: () => ({ ...tree, path: '\\\\wsl.localhost\\Ubuntu\\project' }) },
  { getKnownWorktreeById: () => ({ ...tree, path: '../other' }) },
  {
    activeWorkspaceKey: 'folder:f',
    activeWorktreeId: 'folder:f',
    folderWorkspaces: [{ id: 'f', folderPath: '/home/remote', connectionId: 'remote' }]
  }
])('refuses to turn foreign or ambiguous workspace %s into a local scan', (patch) => {
  expect(selectedLocalWorkspace(state(patch))).toBeUndefined()
})
