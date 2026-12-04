import { describe, expect, it, vi } from 'vitest'
import type {
  RunProjectAssignmentApi,
  RunAssignmentView
} from '../../../../shared/run-project-assignment'
import { RunAssignmentController } from './run-assignment-controller'

const view: RunAssignmentView = {
  runId: 'r1',
  projectId: null,
  projectLabel: null,
  revision: 0,
  status: 'unassigned',
  provenance: 'user_declared',
  trustedExecution: 'unavailable'
}
function setup() {
  const api: RunProjectAssignmentApi = {
    options: vi.fn().mockResolvedValue({
      enabled: true,
      profile: 'personal',
      runs: [{ id: 'r1' }, { id: 'r2' }],
      projects: [{ id: 'p1', label: 'One' }]
    }),
    select: vi.fn().mockResolvedValue({ selectionId: 'token', view }),
    mutate: vi.fn().mockResolvedValue({
      status: 'committed',
      view: { ...view, projectId: 'p1', status: 'user_declared', revision: 1 }
    })
  }
  return { api, controller: new RunAssignmentController(api) }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

describe('native Run assignment controller', () => {
  it('does not select the first Run or Project and refuses actions before explicit selection', async () => {
    const { api, controller } = setup()
    await controller.load()
    expect(controller.snapshot().selection.projectId).toBeNull()
    expect(controller.snapshot().selection.runId).toBeNull()
    await controller.mutate('assign')
    expect(api.mutate).not.toHaveBeenCalled()
    await controller.select('r1', null)
    await controller.mutate('assign')
    expect(api.mutate).not.toHaveBeenCalled()
  })
  it('suppresses stale selection responses and cannot use their tokens', async () => {
    const { api, controller } = setup()
    await controller.load()
    const old = deferred<Awaited<ReturnType<RunProjectAssignmentApi['select']>>>()
    vi.mocked(api.select).mockReturnValueOnce(old.promise)
    const pending = controller.select('r1', 'p1')
    await controller.select('r2', 'p1')
    old.resolve({ selectionId: 'old', view })
    await pending
    await controller.mutate('assign')
    expect(api.mutate).not.toHaveBeenCalled()
    expect(controller.snapshot().selection.runId).toBe('r2')
  })
  it('suppresses stale mutations after selection changes and consumes each token once', async () => {
    const { api, controller } = setup()
    await controller.load()
    await controller.select('r1', 'p1')
    const mutation = deferred<Awaited<ReturnType<RunProjectAssignmentApi['mutate']>>>()
    vi.mocked(api.mutate).mockReturnValueOnce(mutation.promise)
    const pending = controller.mutate('assign')
    await controller.mutate('assign')
    await controller.select('r1', null)
    mutation.resolve({
      status: 'committed',
      view: { ...view, status: 'user_declared', projectId: 'p1' }
    })
    await pending
    expect(api.mutate).toHaveBeenCalledTimes(1)
    expect(controller.snapshot().selection.summary?.status).toBe('unassigned')
  })
  it('shows cancellation and conflict without optimistic state or reusable token', async () => {
    const { api, controller } = setup()
    await controller.load()
    await controller.select('r1', 'p1')
    vi.mocked(api.mutate).mockResolvedValueOnce({ status: 'cancelled', view })
    await controller.mutate('assign')
    expect(controller.snapshot().message).toContain('cancelled')
    expect(controller.snapshot().selection.summary?.status).toBe('unassigned')
    await controller.select('r1', 'p1')
    vi.mocked(api.mutate).mockRejectedValueOnce(new Error('revision conflict'))
    await controller.mutate('assign')
    await controller.mutate('assign')
    expect(controller.snapshot().message).toContain('Refresh')
    expect(api.mutate).toHaveBeenCalledTimes(2)
  })
  it('fails closed when disabled or disposed during loading', async () => {
    const { api, controller } = setup()
    vi.mocked(api.options).mockResolvedValueOnce({
      enabled: false,
      profile: 'personal',
      runs: [],
      projects: []
    })
    await controller.load()
    await controller.select('r1', 'p1')
    expect(api.select).not.toHaveBeenCalled()
    controller.dispose()
    await controller.load()
    expect(controller.snapshot().options).toBeNull()
  })
})

it('clears pending action state on refresh and ignores its late result', async () => {
  const { api, controller } = setup()
  await controller.load()
  await controller.select('r1', 'p1')
  const old = deferred<Awaited<ReturnType<RunProjectAssignmentApi['mutate']>>>()
  vi.mocked(api.mutate).mockReturnValueOnce(old.promise)
  const pending = controller.mutate('assign')
  await controller.load()
  expect(controller.snapshot().busy).toBe(false)
  old.resolve({ status: 'committed', view })
  await pending
  expect(controller.snapshot().selection.summary).toBeNull()
})
