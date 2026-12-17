// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ProjectMapViews } from './ProjectMapViews'
import { scanArchitecture } from './architecture-scan'
import { buildArchitectureGraph, parseModule } from './architecture-graph'
import { fileChangedDevelopmentEventFixture } from '../../../../shared/development-event-fixtures'
import { projectActivityGraphState } from '../../../../shared/project-state/project-state'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../../../../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../../../../shared/activity-graph/development-event-to-activity-graph'

vi.mock('./WorkspaceObservations', () => ({ WorkspaceObservations: () => null }))
vi.mock('./architecture-scan', () => ({ scanArchitecture: vi.fn() }))
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))

const workspace = { workspaceId: 'wt', root: '/project' }
const snapshot = projectActivityGraphState(
  ['a', 'b'].reduce(
    (graph, taskId) =>
      applyActivityGraphUpdate(
        graph,
        projectDevelopmentEventToGraphUpdates(
          fileChangedDevelopmentEventFixture({
            projectId: 'p',
            taskId,
            eventId: `file-${taskId}`,
            payload: { path: `${taskId}.ts`, changeType: 'modified' }
          })
        )!
      ),
    createActivityGraph()
  ),
  'p'
)
const graph = {
  candidates: 2,
  listingLimited: false,
  nodes: buildArchitectureGraph([
    parseModule('a.ts', "import './b'"),
    parseModule('b.ts', 'export function login(){}')
  ])
}
function tab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
}
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})
it('follows file edges to exact task evidence and returns without scanning again', async () => {
  vi.mocked(scanArchitecture).mockResolvedValue(graph)
  render(<ProjectMapViews workspace={workspace} snapshot={snapshot} />)
  expect(await screen.findByText('login')).toBeTruthy()
  const module = screen.getByText('b.ts', { selector: 'h3' })
  expect(module).toBeTruthy()
  const links = screen.getAllByRole('button', { name: 'a.ts' })
  fireEvent.click(links[0])
  expect(screen.getByText('a.ts', { selector: 'h3' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'b.ts' }))
  fireEvent.click(screen.getByRole('button', { name: 'Related tasks' }))
  expect(screen.getByText('0 / 1')).toBeTruthy()
  expect(screen.queryByText('Local test report')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'b' }))
  expect(screen.getByRole('heading', { name: 'b' })).toBeTruthy()
  tab('Activity')
  fireEvent.click(screen.getByRole('button', { name: 'Clear file filter' }))
  expect(screen.getByRole('button', { name: 'a' })).toBeTruthy()
  tab('Architecture')
  expect(screen.getByText('login')).toBeTruthy()
  expect(scanArchitecture).toHaveBeenCalledOnce()
})
it('keeps the team journal independent of any personal source scan', () => {
  render(<ProjectMapViews snapshot={snapshot} />)
  expect(screen.queryByRole('tab', { name: 'Architecture' })).toBeNull()
  tab('Progress')
  expect(screen.getByText('0 / 2')).toBeTruthy()
  expect(screen.queryByText('Local test report')).toBeNull()
  expect(scanArchitecture).not.toHaveBeenCalled()
})
it('discards an in-flight scan when leaving the local workspace and rejects foreign observations', async () => {
  let signal: AbortSignal | undefined
  vi.mocked(scanArchitecture).mockImplementationOnce((_root, token) => {
    signal = token
    return new Promise(() => {})
  })
  const { rerender } = render(<ProjectMapViews key="local" workspace={workspace} />)
  rerender(<ProjectMapViews key="remote" snapshot={snapshot} projectId="another" />)
  expect(signal?.aborted).toBe(true)
  expect(screen.queryByText('a.ts')).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Architecture' })).toBeNull()
})

it('offers a local test report only on unfiltered Personal progress', async () => {
  vi.mocked(scanArchitecture).mockResolvedValue(graph)
  render(<ProjectMapViews workspace={workspace} />)
  await screen.findByText('login')
  tab('Progress')
  expect(screen.getByText('Local test report')).toBeTruthy()
})
