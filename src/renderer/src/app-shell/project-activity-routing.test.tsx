// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { DevelopmentEvent } from '../../../shared/development-event-types'
import ProjectPulseDesktopPage from './ProjectPulseDesktopPage'

const mocks = vi.hoisted(() => ({
  project: 'A' as string | undefined,
  read: vi.fn(),
  hostId: 'local'
}))
vi.mock('./use-selected-impact-project', () => ({
  useSelectedImpactProject: () => ({
    projectId: mocks.project,
    scopeKey: mocks.project,
    repo: mocks.project ? { id: mocks.project, displayName: mocks.project } : undefined,
    hostId: mocks.hostId
  })
}))
vi.mock('../store', () => ({
  useAppStore: (selector: (s: unknown) => unknown) =>
    selector({
      activeRepoId: mocks.project,
      activeWorktreeId: mocks.project,
      getKnownWorktreeById: () => undefined
    })
}))
vi.mock('../components/project-map/map-workspace', () => ({
  selectedLocalWorkspace: () => ({ workspaceId: mocks.project, root: `/${mocks.project}` })
}))
vi.mock('./project-git-events', () => ({ readProjectGitEvents: mocks.read }))
vi.mock('../components/project-pulse/ProjectPulsePage', () => ({
  default: ({ events, state }: { events?: DevelopmentEvent[]; state?: string }) => (
    <div data-testid="activity">
      {state} {events?.map((e) => e.eventId).join(' ')}
    </div>
  )
}))
vi.mock('../components/review-queue/ReviewQueuePage', () => ({
  default: ({ events, state }: { events?: DevelopmentEvent[]; state?: string }) => (
    <div data-testid="review">
      {state} {events?.map((e) => e.eventId).join(' ')}
    </div>
  )
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  mocks.read.mockReset()
  mocks.project = 'A'
  mocks.hostId = 'local'
})
function event(projectId: string, eventId: string) {
  return {
    projectId,
    taskId: '42',
    eventId,
    eventType: 'commit.created',
    payload: { sha: eventId }
  }
}

it.each(['activity', 'review'] as const)('fences A → B → A and refreshes %s', async (view) => {
  vi.useFakeTimers()
  const late = Promise.withResolvers<unknown[]>()
  mocks.read
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce([event('B', 'B42'), event('A', 'wrong')])
    .mockResolvedValueOnce([event('A', 'A42')])
    .mockResolvedValue([event('A', 'A43')])
  const page = () => <ProjectPulseDesktopPage view={view} />
  const app = render(page())
  const body = () => screen.getByTestId(view).textContent
  expect(body()).toContain('loading')
  mocks.project = 'B'
  await act(async () => app.rerender(page()))
  expect(body()).toContain('B42')
  expect(body()).not.toContain('wrong')
  await act(async () => late.resolve([event('A', 'stale')]))
  expect(body()).toContain('B42')
  expect(body()).not.toContain('stale')
  mocks.project = 'A'
  await act(async () => app.rerender(page()))
  expect(body()).toContain('A42')
  expect(body()).not.toContain('B42')
  await act(async () => vi.advanceTimersByTimeAsync(10000).then(() => {}))
  expect(body()).toContain('A43')
  app.unmount()
  expect(vi.getTimerCount()).toBe(0)
})

it('does not read another host or an unselected project', () => {
  mocks.project = undefined
  const app = render(<ProjectPulseDesktopPage />)
  expect(app.container.textContent).toMatch(/Select a project/)
  mocks.project = 'A'
  mocks.hostId = 'ssh:remote'
  app.rerender(<ProjectPulseDesktopPage />)
  expect(app.container.textContent).toMatch(/unavailable/i)
  expect(mocks.read).not.toHaveBeenCalled()
})
it('distinguishes read failures, unavailable sources and an empty project', async () => {
  mocks.read
    .mockRejectedValueOnce(new Error('denied'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce([])
  const app = render(<ProjectPulseDesktopPage />)
  await act(async () => {})
  expect(app.container.textContent).toContain('error')
  mocks.project = 'B'
  await act(async () => app.rerender(<ProjectPulseDesktopPage />))
  expect(app.container.textContent).toMatch(/unavailable/i)
  mocks.project = 'C'
  await act(async () => app.rerender(<ProjectPulseDesktopPage />))
  expect(app.container.textContent).toContain('ready')
})
vi.mock('./project-hosted-review', () => ({ selectProjectReview: () => undefined }))

it('treats the optional unregistered handoff route separately from a failed authorized read', async () => {
  const loadMap = vi
    .fn()
    .mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'offline-context:handoff': Error: No handler registered for 'offline-context:handoff'"
      )
    )
    .mockRejectedValueOnce(new Error('Permission denied'))
  vi.stubGlobal('api', {
    projectSource: { offlineContext: { loadMap, onRetired: () => () => {} } }
  })
  mocks.read.mockResolvedValue([])
  const app = render(<ProjectPulseDesktopPage />)
  await act(async () => {})
  expect(screen.getByTestId('activity').textContent).toContain('ready')
  mocks.project = 'B'
  await act(async () => app.rerender(<ProjectPulseDesktopPage />))
  expect(screen.getByTestId('activity').textContent).toContain('error')
})

it('prioritizes watched tasks, expires revoked native history and disposes listeners', async () => {
  const initial = Promise.withResolvers<unknown>()
  const history = Promise.withResolvers<unknown>()
  const stop = vi.fn()
  let live: (value: unknown) => void
  let retire: () => void
  let invalidate: () => void
  const task = {
    taskId: 'task42',
    taskNodeId: 'node42',
    projectId: 'A',
    testResults: { failed: 1 },
    observedSignals: { failedTest: true },
    reviews: { requested: 0 },
    runs: [],
    evidenceRefs: ['proof-A']
  }
  vi.stubGlobal('api', {
    projectSource: {
      offlineContext: {
        loadMap: () => initial.promise,
        watchMap: (_id: string, update: typeof live) => {
          live = update
          return stop
        },
        onRetired: (cb: () => void) => {
          retire = cb
          return stop
        }
      }
    },
    sessionNativeExecution: {
      listAttempts: () => history.promise,
      onInvalidated: (cb: () => void) => {
        invalidate = cb
        return stop
      }
    }
  })
  mocks.read.mockResolvedValue([])
  const app = render(<ProjectPulseDesktopPage view="review" />)
  await act(async () => {
    live({ projectId: 'A', tasks: [task] })
    initial.resolve(null)
    invalidate()
    history.resolve([
      {
        runId: 'r',
        taskId: 'task42',
        attemptId: 'revoked',
        receivedAt: 500,
        terminalState: 'failed'
      }
    ])
  })
  expect(app.container.textContent).toContain('proof-A')
  expect(app.container.textContent).not.toContain('revoked')
  await act(async () => live({ projectId: 'A', tasks: [{ ...task, projectId: 'B' }] }))
  expect(app.container.textContent).not.toContain('proof-A')
  expect(screen.getByTestId('review').textContent).toContain('error')
  await act(async () => {
    retire()
    live({ projectId: 'A', tasks: [task] })
  })
  expect(app.container.textContent).not.toContain('proof-A')
  app.unmount()
  expect(stop).toHaveBeenCalledTimes(3)
})

it('refreshes new authorized results and stops reading after native invalidation', async () => {
  vi.useFakeTimers()
  let invalidate: () => void = () => {}
  const listAttempts = vi
    .fn()
    .mockResolvedValueOnce([])
    .mockResolvedValue([
      {
        runId: 'r',
        taskId: '42',
        attemptId: 'actual-attempt',
        receivedAt: 500,
        terminalState: 'failed'
      }
    ])
  vi.stubGlobal('api', {
    sessionNativeExecution: {
      listAttempts,
      onInvalidated: (cb: () => void) => {
        invalidate = cb
        return () => {}
      }
    }
  })
  mocks.read.mockResolvedValue([])
  const page = render(<ProjectPulseDesktopPage view="review" />)
  await act(async () => vi.advanceTimersByTimeAsync(31000).then(() => {}))
  expect(page.container.textContent).toContain('actual-attempt')
  expect(listAttempts).toHaveBeenLastCalledWith({ projectId: 'A', workspaceId: 'A' })
  const before = listAttempts.mock.calls.length
  await act(async () => invalidate())
  await act(async () => vi.advanceTimersByTimeAsync(31000).then(() => {}))
  expect(listAttempts).toHaveBeenCalledTimes(before)
  expect(page.container.textContent).not.toContain('actual-attempt')
})
