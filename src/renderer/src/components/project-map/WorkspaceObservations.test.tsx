// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { WorkspaceObservations } from './WorkspaceObservations'

const state = vi.hoisted(() => ({}) as Record<string, unknown>)
vi.mock('../../store', () => ({
  useAppStore: (select: (s: typeof state) => unknown) => select(state)
}))
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))

const props = { workspaceId: 'wt', root: '/project', onOpenFile: vi.fn() }
const worktree = {
  id: 'wt',
  repoId: 'repo',
  path: '/project',
  hostId: 'local',
  workspaceStatus: 'review',
  linkedGitLabMR: 53,
  linkedIssue: 4
}
beforeEach(() => {
  Object.assign(state, {
    repos: [{ id: 'repo', executionHostId: 'local' }],
    activeRepoId: 'repo',
    activeWorktreeId: 'wt',
    activeWorkspaceKey: 'worktree:wt',
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { repo: [worktree] },
    getKnownWorktreeById: () => worktree,
    workspaceStatuses: [{ id: 'review', label: 'In review' }],
    gitStatusByWorktree: {
      wt: [
        { path: 'src/index.ts', area: 'staged', status: 'modified' },
        { path: 'src/other.ts', area: 'unstaged', status: 'deleted' }
      ]
    },
    gitStatusHugeByWorktree: {}
  })
})
afterEach(cleanup)

it('filters the cached Git status by exact path and opens that module', () => {
  render(<WorkspaceObservations {...props} view="activity" selectedFile="src/index.ts" />)
  expect(screen.queryByText('src/other.ts')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /src\/index.ts/ }))
  expect(props.onOpenFile).toHaveBeenCalledWith('src/index.ts')
})

it('distinguishes unavailable, empty and capped Git listings', () => {
  state.gitStatusByWorktree = {}
  const page = <WorkspaceObservations {...props} view="activity" />
  const { rerender } = render(page)
  expect(screen.getByText(/No cached Git status/)).toBeTruthy()
  state.gitStatusByWorktree = { wt: [] }
  rerender(<WorkspaceObservations {...props} view="activity" />)
  expect(screen.getByText(/No matching changes/)).toBeTruthy()
  state.gitStatusHugeByWorktree = { wt: { limit: 500 } }
  rerender(<WorkspaceObservations {...props} view="activity" />)
  expect(screen.getByText(/Partial/)).toBeTruthy()
})

it('does not open deleted or conflicted paths', () => {
  state.gitStatusByWorktree = {
    wt: [
      { path: 'deleted.ts', area: 'staged', status: 'deleted' },
      { path: 'blocked.ts', area: 'unstaged', status: 'modified', conflictStatus: 'unresolved' }
    ]
  }
  const onOpenFile = vi.fn()
  render(<WorkspaceObservations {...props} onOpenFile={onOpenFile} view="activity" />)
  fireEvent.click(screen.getByText('deleted.ts'))
  fireEvent.click(screen.getByText('Conflict'))
  expect(onOpenFile).not.toHaveBeenCalled()
})

it('uses configured status labels and provider-qualified work items', () => {
  render(<WorkspaceObservations {...props} view="progress" />)
  expect(screen.getByText(/In review/)).toBeTruthy()
  expect(screen.getByText(/GitLab !53/)).toBeTruthy()
  expect(screen.getByText(/GitHub #4/)).toBeTruthy()
})

it('does not treat a folder as a Git worktree', () => {
  state.activeWorkspaceKey = 'folder:one'
  state.activeWorktreeId = 'folder:one'
  state.folderWorkspaces = [
    {
      id: 'one',
      folderPath: '/project',
      executionHostId: 'local',
      linkedTask: { provider: 'jira', jiraIdentifier: 'TEAM-17', title: 'Update adapter' }
    }
  ]
  const folder = { ...props, workspaceId: 'folder:one' }
  const { rerender } = render(<WorkspaceObservations {...folder} view="progress" />)
  expect(screen.getByText(/TEAM-17/)).toBeTruthy()
  rerender(<WorkspaceObservations {...folder} view="activity" />)
  expect(screen.queryByText(/Git/)).toBeNull()
})

it('rejects stale roots, changed hosts and ambiguous cache keys', () => {
  const { container, rerender } = render(
    <WorkspaceObservations {...props} root="/elsewhere" view="activity" />
  )
  expect(container.textContent).toBe('')
  state.activeWorkspaceExecutionHostId = 'ssh:other'
  rerender(<WorkspaceObservations {...props} view="progress" />)
  expect(container.textContent).toBe('')
  state.activeWorkspaceExecutionHostId = 'local'
  state.worktreesByRepo = { repo: [worktree, { ...worktree, hostId: 'ssh:other' }] }
  rerender(<WorkspaceObservations {...props} view="activity" />)
  expect(container.textContent).toBe('')
})
