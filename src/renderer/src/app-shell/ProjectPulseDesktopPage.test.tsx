// @vitest-environment happy-dom
import { act, useEffect, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppState } from '../store/types'
import type { Repo } from '../../../shared/repo-types'
import type { ProjectHostSetupProjection } from '../../../shared/project-host-setup-projection'
import ProjectMapDesktopPage from './ProjectMapDesktopPage'
import ProjectPulseDesktopPage from './ProjectPulseDesktopPage'

const mocks = vi.hoisted(() => ({
  repo: vi.fn(),
  projection: vi.fn(),
  store: vi.fn(),
  mount: vi.fn(),
  unmount: vi.fn()
}))
vi.mock('./project-git-events', () => ({ readProjectGitEvents: async () => [] }))
vi.mock('./project-hosted-review', () => ({ selectProjectReview: () => undefined }))
vi.mock('../components/project-map/map-workspace', () => ({
  selectedLocalWorkspace: () => (mocks.repo() ? { workspaceId: 'wt-1', root: '/repo' } : undefined),
  nestedWorkspacePaths: () => []
}))
vi.mock('../store/selectors', () => ({
  useActiveRepo: mocks.repo,
  useProjectHostSetupProjection: mocks.projection
}))
vi.mock('../store', () => ({ useAppStore: mocks.store }))
vi.mock('../components/project-pulse/ProjectPulsePage', () => ({
  default: function Pulse({ projectId }: { projectId?: string }) {
    const [initialProjectId] = useState(projectId)
    useEffect(() => {
      mocks.mount(initialProjectId)
      return () => {
        mocks.unmount(initialProjectId)
      }
    }, [initialProjectId])
    return <p>{projectId ?? 'No authorized project selection'}</p>
  }
}))
vi.mock('../components/project-map/ProjectMapViews', async () => ({
  ProjectMapViews: (await import('../components/project-map/ProjectMapPage')).default
}))
vi.mock('../components/project-map/SelectedPrSourcePanel', () => ({ default: () => null }))
vi.mock('../components/project-map/LocalRunRecordsPanel', () => ({
  LocalRunRecordsPanel: () => null
}))
vi.mock('../components/project-map/SessionNativeExecutionPanel', () => ({
  SessionNativeExecutionPanel: () => null
}))
vi.mock('../components/project-map/ProjectMapPage', () => ({
  default: ({
    projectId,
    impactDeliveryProjectId
  }: {
    projectId?: string
    impactDeliveryProjectId?: string
  }) => (
    <p>
      {projectId ?? 'none'} / {impactDeliveryProjectId ?? 'none'}
    </p>
  )
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let container: HTMLDivElement
let state: Pick<
  AppState,
  | 'activeWorkspaceKey'
  | 'activeWorktreeId'
  | 'activeWorkspaceExecutionHostId'
  | 'folderWorkspaces'
  | 'projectGroups'
>
const repo: Repo = { id: 'repo-1', path: '/repo', displayName: 'Repo', badgeColor: '', addedAt: 1 }
const projection: ProjectHostSetupProjection = {
  projects: [
    {
      id: 'canonical-project',
      displayName: 'Project',
      badgeColor: '',
      sourceRepoIds: ['repo-1'],
      createdAt: 1,
      updatedAt: 1
    }
  ],
  setups: ['local', 'ssh:remote'].map((hostId) => ({
    id: hostId,
    projectId: 'canonical-project',
    hostId: hostId as 'local' | 'ssh:remote',
    repoId: 'repo-1',
    path: '/repo',
    displayName: 'Repo',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 1,
    updatedAt: 1
  }))
}
beforeEach(() => {
  vi.clearAllMocks()
  state = {
    activeWorkspaceKey: 'worktree:wt-1',
    activeWorktreeId: 'wt-1',
    activeWorkspaceExecutionHostId: 'local',
    folderWorkspaces: [],
    projectGroups: []
  }
  mocks.repo.mockReturnValue(repo)
  mocks.projection.mockReturnValue(projection)
  mocks.store.mockImplementation((selector: (value: AppState) => unknown) =>
    selector(state as AppState)
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})
async function render(): Promise<void> {
  await act(async () => root.render(<ProjectPulseDesktopPage />))
}

describe('Pulse desktop selection scope', () => {
  it('uses the catalog canonical Project identity rather than a repository ID', async () => {
    await render()
    expect(container.querySelector('p')?.textContent).toBe('canonical-project')
  })
  it('does not fabricate a canonical Project from a folder identity', async () => {
    mocks.repo.mockReturnValue(null)
    state.activeWorkspaceKey = 'folder:folder-1'
    state.activeWorktreeId = 'folder:folder-1'
    await render()
    expect(container.textContent).toMatch(/unavailable/i)
    expect(mocks.mount).not.toHaveBeenCalled()
  })
  it('remounts when folder identity changes and when switching from folder to repository', async () => {
    mocks.repo.mockReturnValue(null)
    state.activeWorkspaceKey = 'folder:folder-1'
    state.activeWorktreeId = 'folder:folder-1'
    await render()
    const firstNotice = container.firstChild
    state.activeWorkspaceKey = 'folder:folder-2'
    state.activeWorktreeId = 'folder:folder-2'
    await render()
    expect(container.firstChild).not.toBe(firstNotice)
    const secondNotice = container.firstChild
    expect(mocks.mount).not.toHaveBeenCalled()
    mocks.repo.mockReturnValue(repo)
    state.activeWorkspaceKey = 'worktree:wt-1'
    state.activeWorktreeId = 'wt-1'
    await render()
    expect(container.firstChild).not.toBe(secondNotice)
    expect(mocks.mount).toHaveBeenCalledExactlyOnceWith('canonical-project')
    expect(container.querySelector('p')?.textContent).toBe('canonical-project')
  })
  it('remounts the same canonical project when execution host changes', async () => {
    await render()
    state.activeWorkspaceExecutionHostId = 'ssh:remote'
    await render()
    expect(mocks.unmount).toHaveBeenCalledWith('canonical-project')
    expect(mocks.mount).toHaveBeenCalledTimes(1)
    expect(container.textContent).toMatch(/unavailable/i)
    state.activeWorkspaceExecutionHostId = 'local'
    await render()
    expect(mocks.mount).toHaveBeenCalledTimes(2)
    expect(container.querySelector('p')?.textContent).toBe('canonical-project')
  })
})

describe('Map desktop Impact selection', () => {
  it('uses the single mapped project and drops it for a folder or unmapped host', async () => {
    const renderMap = () => act(async () => root.render(<ProjectMapDesktopPage />))
    await renderMap()
    expect(container.textContent).toBe('repo-1 / canonical-project')
    state.activeWorkspaceExecutionHostId = 'ssh:other'
    await renderMap()
    expect(container.textContent).toBe('repo-1 / none')
    state.activeWorkspaceExecutionHostId = 'local'
    state.activeWorkspaceKey = 'folder:folder-1'
    await renderMap()
    expect(container.textContent).toBe('repo-1 / none')
  })
})
