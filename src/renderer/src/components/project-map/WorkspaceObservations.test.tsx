// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildArchitectureGraph, parseModule } from './architecture-graph'
import { parseDevelopmentEventReplay } from '../../../../shared/development-event-schema'
import { observeGitChanges } from './GitChangeImpact'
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

function impactScan() {
  const nodes = buildArchitectureGraph([
    parseModule('src/index.ts', "import './consumer'"),
    parseModule('src/second.ts', ''),
    parseModule('src/consumer.ts', "import './index'; import './second'"),
    parseModule('src/page.ts', "import './consumer'"),
    parseModule('src/broken.ts', "import './second'"),
    parseModule('src/other.ts', "import './index'")
  ])
  return { nodes, candidates: nodes.length, listingLimited: false }
}

it('shows one shortest path per importer across changed files, without traversing conflicted or deleted files', () => {
  state.gitStatusByWorktree = {
    wt: [
      { path: 'src/index.ts', area: 'staged', status: 'added' },
      { path: 'src/index.ts', area: 'unstaged', status: 'modified' },
      { path: 'src/second.ts', area: 'unstaged', status: 'modified' },
      { path: 'src/other.ts', area: 'staged', status: 'deleted' },
      { path: 'src/broken.ts', area: 'unstaged', status: 'modified', conflictStatus: 'unresolved' },
      { path: 'private.txt', area: 'unstaged', status: 'modified' }
    ]
  }
  const scan = impactScan()
  const page = <WorkspaceObservations {...props} view="architecture" scan={scan} />
  const { rerender } = render(page)
  fireEvent.click(screen.getByRole('button', { name: 'Analyze Git changes' }))
  expect(screen.getByText(/Changed files · 2/)).toBeTruthy()
  expect(screen.getByText(/Direct · 1/)).toBeTruthy()
  expect(screen.getByText(/Indirect · 1/)).toBeTruthy()
  expect(screen.getByText(/Excluded paths · 3/)).toBeTruthy()
  expect(screen.queryByText(/private.txt|broken.ts|other.ts/)).toBeNull()
  expect(screen.getAllByRole('button', { name: /src\/page.ts/ })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: /src\/page.ts/ }))
  expect(props.onOpenFile).toHaveBeenCalledWith('src/page.ts')
  state.gitStatusByWorktree = { wt: [] }
  rerender(<WorkspaceObservations {...props} view="architecture" scan={scan} />)
  expect(screen.queryByText(/src\/page.ts/)).toBeNull()
})
it('drops results after rescan, distinguishes partial cache and respects worktree boundaries', () => {
  state.gitStatusHugeByWorktree = { wt: { limit: 500 } }
  const page = () => <WorkspaceObservations {...props} view="architecture" scan={impactScan()} />
  const { rerender, container } = render(page())
  fireEvent.click(screen.getByRole('button', { name: 'Analyze Git changes' }))
  expect(screen.getByText(/Partial Git listing/)).toBeTruthy()
  expect(screen.getByText(/Changed files · 1/)).toBeTruthy()
  rerender(page())
  expect(screen.queryByText(/Changed files/)).toBeNull()
  state.activeWorkspaceExecutionHostId = 'ssh:elsewhere'
  rerender(page())
  expect(container.textContent).toBe('')
})

it('replays local file observations without asserting an author, run, file contents or old paths', () => {
  const { events, graph } = observeGitChanges({
    scan: impactScan(),
    capped: false,
    entries: [
      { path: 'src/index.ts', area: 'staged', status: 'renamed', oldPath: 'src/other.ts' },
      { path: 'src/index.ts', area: 'unstaged', status: 'modified' },
      { path: 'src/second.ts', area: 'untracked', status: 'untracked' },
      { path: 'src/consumer.ts', area: 'unstaged', status: 'modified', submoduleRoot: 'src' },
      { path: '../.env', area: 'untracked', status: 'untracked' }
    ]
  })
  expect(events.map((e) => [e.eventType, e.payload.changeType, e.payload.path])).toEqual([
    ['file.changed', 'renamed', 'src/index.ts'],
    ['file.changed', 'added', 'src/second.ts']
  ])
  expect(new Set(events.map((e) => e.eventId)).size).toBe(2)
  expect(new Set(events.map((e) => e.projectId)).size).toBe(1)
  expect(events.every((e) => e.actor.type === 'system' && !e.taskId && !e.sessionId)).toBe(true)
  expect(JSON.stringify(events)).not.toMatch(/\.env|other\.ts|consumer\.ts|import /)
  expect(graph.nodes.some((n) => n.path === 'src/other.ts')).toBe(false)
  expect(parseDevelopmentEventReplay(JSON.parse(JSON.stringify(events)))).toEqual({
    ok: true,
    events
  })
})
it('drops impact after HEAD changes even if cached paths stay the same', () => {
  const scan = impactScan()
  const page = () => <WorkspaceObservations {...props} view="architecture" scan={scan} />
  state.gitStatusHeadByWorktree = { wt: 'a' }
  const { rerender } = render(page())
  fireEvent.click(screen.getByRole('button', { name: 'Analyze Git changes' }))
  expect(screen.getByText(/Changed files · 1/)).toBeTruthy()
  state.gitStatusHeadByWorktree = { wt: 'b' }
  rerender(page())
  expect(screen.queryByText(/Changed files/)).toBeNull()
})
