// @vitest-environment happy-dom
import { act } from 'react'
import { render, screen } from '@testing-library/react'
import { useAppStore } from '../store'
import { scanArchitecture } from '../components/project-map/architecture-scan'
import { buildArchitectureGraph, parseModule } from '../components/project-map/architecture-graph'
import type { AppState } from '../store/types'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import ProjectMapDesktopPage from './ProjectMapDesktopPage'

vi.mock('../components/project-map/architecture-scan', () => ({ scanArchitecture: vi.fn() }))
vi.mock('../components/project-map/LanTeamControls', () => ({
  useLanText: () => (en: string) => en
}))

const scope = vi.hoisted(() => ({
  repo: { id: 'repo-a' },
  projectId: 'project-a',
  scopeKey: 'scope-a',
  hostId: 'local'
}))
vi.mock('./use-selected-impact-project', () => ({ useSelectedImpactProject: () => scope }))
vi.mock('../components/project-map/SelectedPrSourcePanel', () => ({
  default: ({ state }: { state: { status: string } }) => <span>Source {state.status}</span>
}))
vi.mock('../components/project-map/LocalRunRecordsPanel', () => ({
  LocalRunRecordsPanel: ({ projectId }: { projectId: string }) => <span>Records {projectId}</span>
}))
vi.mock('../components/project-map/SessionNativeExecutionPanel', () => ({
  SessionNativeExecutionPanel: ({ projectId }: { projectId: string }) => (
    <span>Native {projectId}</span>
  )
}))
vi.mock('../components/project-map/ProjectMapPage', () => ({
  default: ({
    projectId,
    impactDeliveryProjectId
  }: {
    projectId?: string
    impactDeliveryProjectId?: string
  }) => (
    <span>
      Map {projectId} Impact {impactDeliveryProjectId}
    </span>
  )
}))

const container = document.createElement('div')
const root = createRoot(container)
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => {
  scope.hostId = 'local'
})

it('keeps offline Map and Impact scope alongside local Run and native gates', async () => {
  await act(async () => root.render(<ProjectMapDesktopPage />))
  expect(container.textContent).toContain('Source disabled')
  expect(container.textContent).toContain('Records project-a')
  expect(container.textContent).toContain('Native project-a')
  expect(container.textContent).toContain('Map repo-a Impact project-a')
  scope.hostId = 'ssh:remote'
  await act(async () => root.render(<ProjectMapDesktopPage />))
  expect(container.textContent).not.toContain('Records project-a')
  expect(container.textContent).not.toContain('Native project-a')
  expect(container.textContent).toContain('Map repo-a Impact project-a')
  await act(async () => root.unmount())
})

it('retires the old scan if a checkout is replaced at the same path', async () => {
  const previous = useAppStore.getState()
  function select(instanceId: string) {
    const tree = { id: 'wt', path: '/demo', repoId: 'repo-a', hostId: 'local', instanceId }
    useAppStore.setState({
      activeRepoId: 'repo-a',
      repos: [{ id: 'repo-a', executionHostId: 'local' }],
      activeWorktreeId: 'wt',
      activeWorkspaceKey: 'worktree:wt',
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: { 'repo-a': [tree] },
      getKnownWorktreeById: () => tree
    } as unknown as Partial<AppState>)
  }
  const scan = (name: string) => ({
    candidates: 1,
    listingLimited: false,
    nodes: buildArchitectureGraph([parseModule(name, 'export const value = 1')])
  })
  vi.mocked(scanArchitecture)
    .mockResolvedValueOnce(scan('old.ts'))
    .mockResolvedValueOnce(scan('new.ts'))
  select('first')
  const page = render(<ProjectMapDesktopPage />)
  try {
    await screen.findByRole('heading', { name: 'old.ts' })
    const signal = vi.mocked(scanArchitecture).mock.calls[0][1]
    act(() => select('second'))
    expect(signal.aborted).toBe(true)
    expect(screen.queryByRole('heading', { name: 'old.ts' })).toBeNull()
    await screen.findByRole('heading', { name: 'new.ts' })
    expect(scanArchitecture).toHaveBeenCalledTimes(2)
  } finally {
    page.unmount()
    useAppStore.setState(previous, true)
  }
})
