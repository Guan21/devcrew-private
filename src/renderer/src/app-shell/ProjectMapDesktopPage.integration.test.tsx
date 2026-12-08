// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import ProjectMapDesktopPage from './ProjectMapDesktopPage'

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
