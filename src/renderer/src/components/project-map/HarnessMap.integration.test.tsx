// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { buildHarness } from '../../../../shared/harness/builder'
import { desktopPlan } from '../harness/desktop-plan'
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog'
import { useAppStore } from '../../store'
import { HarnessMapLink } from '../harness/HarnessMapLink'
import { LiveHarness } from '../harness/LiveHarness'
import { ExecutionReportPanel } from '../harness/ExecutionReport'
import { ProjectMapViews } from './ProjectMapViews'
import { selectedLocalWorkspace } from './map-workspace'
import type { AppState } from '../../store/types'

vi.mock('./WorkspaceObservations', () => ({ WorkspaceObservations: () => null }))
vi.mock('./ArchitectureMap', () => ({
  ArchitectureMap: ({ onExplore }: { onExplore: (view: string, path: string) => void }) => (
    <button onClick={() => onExplore('activity', 'index.ts')}>File activity</button>
  )
}))
vi.mock('./LanTeamControls', () => ({ useLanText: () => (en: string) => en }))

function workspaceState(id: string) {
  const tree = {
    id: 'wt',
    repoId: 'r',
    path: '/qa',
    hostId: 'local',
    head: 'abc',
    isMainWorktree: false,
    isBare: false,
    instanceId: id,
    identity: { key: `wt2:local:${id}`, instanceId: id, executionHostId: 'local' }
  }
  return {
    activeRepoId: 'r',
    repos: [{ id: 'r', executionHostId: 'local' }],
    activeWorktreeId: 'wt',
    activeWorkspaceKey: 'worktree:wt',
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { r: [tree] },
    getKnownWorktreeById: () => tree
  } as unknown as AppState
}
function workspace(id: string) {
  return selectedLocalWorkspace(workspaceState(id))!
}
function tab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('shows observed work only on its target checkout after closing Harness and never attributes it to a file', async () => {
  const plan = await desktopPlan(
    JSON.stringify(
      buildHarness({ agent: 'codex', goal: 'private-goal', acceptance: 'private-check' })
    )
  )
  const target = {
    run: 'run_check',
    digest: plan.digest,
    maxParallel: 1,
    worktree: 'identity:wt2:local:qa'
  }
  const tasks = plan.order.map((id, i) => ({
    id,
    taskId: `task_${i}`,
    dispatchId: `ctx_${i}`,
    state: 'succeeded'
  }))
  const result = {
    target,
    tasks,
    phase: 'completed',
    executionDigest: 'e'.repeat(64),
    history: [],
    sessionId: 'private-session',
    queued: null
  }
  const request = vi.fn().mockResolvedValue(result)
  vi.stubGlobal('api', { harnessControl: { request } })
  const live = render(<LiveHarness plan={plan} target={target} />)
  await screen.findByText('Execution report')
  live.unmount()
  const imported = render(
    <ExecutionReportPanel
      plan={plan}
      receipt={JSON.stringify({
        ok: true,
        result: {
          ...target,
          run: 'run_forged',
          tasks,
          status: 'workers_succeeded',
          executionDigest: result.executionDigest
        }
      })}
    />
  )
  expect(screen.getByText(/Imported snapshot/)).toBeTruthy()
  imported.unmount()
  const map = render(<ProjectMapViews workspace={workspace('qa')} />)
  fireEvent.click(screen.getByText('File activity'))
  expect(screen.queryByText(/run_check/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Clear file filter' }))
  expect(screen.getByText(/run_check/)).toBeTruthy()
  expect(screen.getByText('Observed task changes')).toBeTruthy()
  expect(screen.queryByText(/No authorized project observations/)).toBeNull()
  expect(screen.queryByText(/run_forged/)).toBeNull()
  tab('Progress')
  expect(screen.getByText('3 / 3')).toBeTruthy()
  expect(screen.queryByText(/No authorized project observations/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'View Harness evidence' }))
  expect(screen.getAllByText('task_2 · ctx_2')).toHaveLength(2)
  expect(map.container.textContent).toContain('ctx_2')
  fireEvent.click(screen.getByText('Agent events · 3'))
  expect(screen.getAllByText('agent.completed')).toHaveLength(3)
  expect(screen.queryByText('agent.started')).toBeNull()
  expect(map.container.textContent).not.toMatch(/private-|run_forged/)
  expect(request.mock.calls).toEqual([[{ type: 'status', target }]])
  map.rerender(<ProjectMapViews workspace={workspace('new')} />)
  expect(screen.queryByText(/run_check/)).toBeNull()
  tab('Activity')
  expect(screen.getByText(/No authorized project observations/)).toBeTruthy()
  map.rerender(<ProjectMapViews />)
  expect(screen.queryByText(/run_check/)).toBeNull()
  map.unmount()
  const saved = useAppStore.getState()
  const open = vi.fn()
  const activate = vi.fn(() => true)
  const closed = vi.fn()
  try {
    useAppStore.setState({
      ...workspaceState('replacement'),
      setActiveWorktree: activate,
      openProjectMapPage: open
    })
    const link = (run: string) => (
      <Dialog open onOpenChange={closed}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Harness</DialogTitle>
          <HarnessMapLink target={{ ...target, run }} />
        </DialogContent>
      </Dialog>
    )
    const dialog = render(link('run_other'))
    const label = 'Open target in Project Map'
    expect(screen.queryByText(label)).toBeNull()
    dialog.rerender(link(target.run))
    fireEvent.click(screen.getByText(label))
    expect(activate).not.toHaveBeenCalled()
    expect(closed).not.toHaveBeenCalled()
    useAppStore.setState(workspaceState('qa'))
    fireEvent.click(screen.getByText(label))
    expect(activate).toHaveBeenCalledWith('wt', 'local', expect.any(Object))
    expect(open).toHaveBeenCalledOnce()
    expect(closed).toHaveBeenCalledWith(false)
    expect(request).toHaveBeenCalledOnce()
  } finally {
    useAppStore.setState(saved, true)
  }
})
