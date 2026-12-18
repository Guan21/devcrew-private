// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LanState, LanCommand } from '../../../../shared/lan-team'
import { SHARE_DURATION_MS } from '../../../../shared/lan-collaboration'
import { useHarnessSnapshots, type HarnessMapSnapshot } from '../harness/map-snapshots'
import { LanCollaboration } from './LanCollaboration'

const app = vi.hoisted(() => ({
  gitStatusByWorktree: { wt: [] as { path: string }[] },
  gitStatusHugeByWorktree: {},
  settings: { activeRuntimeEnvironmentId: null as null | string }
}))
vi.mock('../../store', () => ({ useAppStore: (read: (s: typeof app) => unknown) => read(app) }))
const send = vi.fn<(_: LanCommand) => Promise<void>>()
const request = vi.fn()
const target = {
  worktree: 'identity:wt2:local:unique',
  digest: 'a'.repeat(64),
  maxParallel: 1,
  run: 'run_hidden'
}
const workspace = {
  root: '/private',
  workspaceId: 'wt',
  instanceId: 'one',
  harnessTarget: target.worktree
}
const step = {
  taskId: 'task_local',
  id: 'build',
  agent: 'codex',
  state: 'running',
  dispatchId: 'ctx_local'
}
const executionDigest = 'b'.repeat(64)
const source = {
  ...target,
  executionDigest,
  source: 'desktop_snapshot',
  tasks: [step]
} as HarnessMapSnapshot
const view = { target, executionDigest, sessionId: crypto.randomUUID(), tasks: [step] }
const teamId = crypto.randomUUID()
const sessionId = crypto.randomUUID()
const deviceId = 'a'.repeat(24)
const team = {
  teamId,
  deviceId,
  mode: 'connected',
  addresses: [],
  role: 'member',
  snapshot: { projectId: 'team-project', tasks: [{ taskId: 'Alpha', projectId: 'team-project' }] },
  collaboration: { sessionId, peers: [], inbox: [], activity: [] }
} as unknown as LanState
const props = { state: team, workspace, send, busy: false }
function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function select(name: string, key: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name }), { key })
}
function configure() {
  click('Share activity')
  select('Team task', 'a')
}
const tick = async (ms: number) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', { harnessControl: { request } })
  request.mockReset().mockResolvedValue(view)
  send.mockReset().mockResolvedValue(undefined)
  useHarnessSnapshots.setState([source], true)
  app.gitStatusByWorktree.wt = [
    'src/a.ts',
    'src/a.ts',
    '../unsafe',
    '.env',
    '/secret',
    'src/b.ts'
  ].map((path) => ({ path }))
  app.settings.activeRuntimeEnvironmentId = null
})
afterEach(() => {
  cleanup()
  useHarnessSnapshots.setState([], true)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('requires deliberate selection and limits manual sharing to eligible changed paths', async () => {
  const { rerender } = render(<LanCollaboration {...props} />)
  configure()
  expect(screen.getAllByRole('checkbox')).toHaveLength(2)
  expect(screen.getByRole('button', { name: 'Start sharing' }).hasAttribute('disabled')).toBe(true)
  expect(request).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('checkbox', { name: 'src/a.ts' }))
  click('Start sharing')
  await tick(0)
  const command = send.mock.calls[0][0]
  expect(command).toEqual({
    type: 'share',
    teamId,
    sessionId,
    shareId: expect.any(String),
    agent: 'manual',
    taskId: 'Alpha',
    phase: 'working',
    paths: ['src/a.ts']
  })
  await tick(15000)
  expect(send).toHaveBeenLastCalledWith({ ...command, type: 'sync' })
  app.gitStatusByWorktree.wt = [{ path: 'src/b.ts' }]
  rerender(<LanCollaboration {...props} />)
  await tick(15000)
  expect(send).toHaveBeenCalledTimes(3)
  expect(send).toHaveBeenLastCalledWith({
    type: 'unshare',
    teamId,
    sessionId,
    shareId: expect.any(String)
  })
})

it('bounds the number of selected paths without automatically adding new changes', () => {
  app.gitStatusByWorktree.wt = Array.from({ length: 9 }, (_, i) => ({ path: `src/${i}.ts` }))
  render(<LanCollaboration {...props} />)
  configure()
  const paths = screen.getAllByRole('checkbox')
  for (const path of paths.slice(0, 8)) {
    fireEvent.click(path)
  }
  expect(paths[8].hasAttribute('disabled')).toBe(true)
})

it('streams only updates to the selected local dispatch and never sends local identifiers', async () => {
  render(<LanCollaboration {...props} />)
  configure()
  select('Progress source', 'c')
  await tick(0)
  expect(request).toHaveBeenLastCalledWith({ type: 'status', target })
  expect(send).not.toHaveBeenCalled()
  click('Start sharing')
  await tick(0)
  const command = send.mock.calls[0][0]
  expect(command).toEqual({
    type: 'share',
    teamId,
    sessionId,
    shareId: expect.any(String),
    taskId: 'Alpha',
    agent: 'codex',
    phase: 'running',
    paths: []
  })
  await tick(3000)
  expect(send).toHaveBeenCalledTimes(1)
  request.mockResolvedValue({ ...view, tasks: [{ ...step, state: 'succeeded' }] })
  await tick(3000)
  expect(send).toHaveBeenLastCalledWith({ ...command, type: 'sync', phase: 'succeeded' })
  click('Stop sharing')
  await tick(16000)
  expect(send).toHaveBeenCalledTimes(3)
  expect(send).toHaveBeenLastCalledWith({
    type: 'unshare',
    teamId,
    sessionId,
    shareId: expect.any(String)
  })
})

it.each([
  null,
  { ...view, sessionId: crypto.randomUUID() },
  { ...view, tasks: [{ ...step, dispatchId: 'ctx_foreign' }] },
  { ...view, executionDigest: 'd'.repeat(64) }
])('retires a share when its live source is lost or replaced', async (next) => {
  render(<LanCollaboration {...props} />)
  configure()
  select('Progress source', 'c')
  await tick(0)
  click('Start sharing')
  await tick(0)
  request.mockResolvedValue(next)
  await tick(2600)
  request.mockResolvedValue(view)
  await tick(16000)
  expect(send.mock.calls.map(([c]) => c.type)).toEqual(['share', 'unshare'])
})

it('does not renew during another action and stops at the authorization limit', async () => {
  const { rerender } = render(<LanCollaboration {...props} />)
  configure()
  fireEvent.click(screen.getByRole('checkbox', { name: 'src/a.ts' }))
  click('Start sharing')
  await tick(0)
  rerender(<LanCollaboration {...props} busy />)
  await tick(15000)
  expect(send).toHaveBeenCalledTimes(1)
  rerender(<LanCollaboration {...props} />)
  await tick(SHARE_DURATION_MS)
  expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'unshare' }))
})

it('allows a reviewer to see overlap only across distinct devices', () => {
  const row = {
    taskId: 'Alpha',
    deviceId,
    paths: ['src/a.ts', 'src/b.ts'],
    agent: 'manual',
    phase: 'working'
  } as const
  const other = { ...row, taskId: 'Beta', deviceId: 'b'.repeat(24), paths: ['src/a.ts'] }
  const state = {
    ...team,
    role: 'reviewer',
    collaboration: { ...team.collaboration!, activity: [{ ...row, paths: [...row.paths] }, other] }
  } as LanState
  const { rerender } = render(<LanCollaboration {...props} state={state} />)
  expect(screen.queryByRole('button', { name: 'Share activity' })).toBeNull()
  expect(screen.getByRole('alert').textContent).toContain('src/a.ts')
  expect(screen.getByRole('alert').textContent).not.toContain('src/b.ts')
  rerender(
    <LanCollaboration
      {...props}
      state={{ ...state, collaboration: { ...state.collaboration!, activity: [other] } }}
    />
  )
  expect(screen.queryByRole('alert')).toBeNull()
})

it('hides sharing for unresolved workspaces and avoids non-local or imported reports', () => {
  const { rerender } = render(<LanCollaboration {...props} workspace={undefined} />)
  expect(screen.queryByRole('button', { name: 'Share activity' })).toBeNull()
  useHarnessSnapshots.setState([{ ...source, source: 'imported_receipt' }], true)
  rerender(<LanCollaboration {...props} />)
  configure()
  expect(screen.queryByRole('combobox', { name: 'Progress source' })).toBeNull()
  expect(request).not.toHaveBeenCalled()
})

it('keeps the 15-second lease renewal after a phase change and drops delayed replies on exit', async () => {
  const { rerender } = render(<LanCollaboration {...props} />)
  configure()
  select('Progress source', 'c')
  await tick(0)
  click('Start sharing')
  await tick(0)
  request.mockResolvedValue({ ...view, tasks: [{ ...step, state: 'succeeded' }] })
  await tick(2000)
  await tick(13000)
  expect(send.mock.calls.map(([c]) => c.type)).toEqual(['share', 'sync', 'sync'])
  const pending = Promise.withResolvers<typeof view>()
  request.mockReturnValue(pending.promise)
  await tick(2000)
  rerender(<LanCollaboration {...props} workspace={{ ...workspace, instanceId: 'replacement' }} />)
  pending.resolve(view)
  await tick(30000)
  expect(send).toHaveBeenCalledTimes(3)
  expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
})

it('does not resume after component remount when the network returns', async () => {
  const { rerender } = render(<LanCollaboration {...props} />)
  configure()
  fireEvent.click(screen.getByRole('checkbox', { name: 'src/a.ts' }))
  click('Start sharing')
  await tick(0)
  rerender(
    <LanCollaboration {...props} state={{ ...team, mode: 'reconnecting', error: 'network' }} />
  )
  await tick(30000)
  rerender(<LanCollaboration {...props} />)
  await tick(30000)
  expect(send).toHaveBeenCalledTimes(1)
  expect(screen.queryByRole('button', { name: 'Stop sharing' })).toBeNull()
})

it('does not continue when the read-only poll exceeds its deadline', async () => {
  render(<LanCollaboration {...props} />)
  configure()
  select('Progress source', 'c')
  await tick(0)
  click('Start sharing')
  await tick(0)
  const pending = Promise.withResolvers<typeof view>()
  request.mockReturnValue(pending.promise)
  await tick(6600)
  pending.resolve(view)
  await tick(20000)
  expect(send.mock.calls.map(([c]) => c.type)).toEqual(['share', 'unshare'])
})
