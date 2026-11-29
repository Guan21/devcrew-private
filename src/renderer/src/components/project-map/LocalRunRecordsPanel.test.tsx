// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LocalRunRecords } from '../../../../shared/local-run-records'
import type { RunProjectAssignmentApi } from '../../../../shared/run-project-assignment'
import { LocalRunRecordsPanel } from './LocalRunRecordsPanel'

let root: Root, element: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
})
afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  vi.unstubAllGlobals()
})
function fixture() {
  let invalidate = () => {}
  const records = vi.fn<NonNullable<RunProjectAssignmentApi['records']>>(
    async ({ projectId, runId }) => ({
      projectId,
      runId,
      status: 'ready',
      revision: 1,
      association: 'user_declared',
      source: 'committed_local_database',
      agentIdentity: 'unavailable',
      executionIdentity: 'unavailable',
      taskProjectOwnership: 'unverified',
      tasks: [
        { taskId: 'task-record', recordedStatus: 'dispatched' },
        { taskId: 'completed-record', recordedStatus: 'completed' }
      ],
      truncated: false
    })
  )
  const api = {
    options: async () => ({
      enabled: true,
      profile: 'isolated-development',
      projects: [],
      runs: [{ id: 'run' }]
    }),
    records,
    onRecordsInvalidated: (listener: () => void) => {
      invalidate = listener
      return () => {
        invalidate = () => {}
      }
    }
  } as unknown as RunProjectAssignmentApi
  return { api, records, invalidate: () => invalidate() }
}
async function read() {
  await act(async () => {
    element.querySelector<HTMLButtonElement>('[data-read-local-records]')!.click()
  })
}
it('consumes records with declaration, database-status and unavailable identity labels', async () => {
  const f = fixture()
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  await read()
  expect(f.records).toHaveBeenCalledExactlyOnceWith({ projectId: 'p-a', runId: 'run' })
  expect(element.textContent).toContain('user_declared')
  expect(element.textContent).toContain('Dispatched; start unverified')
  expect(element.textContent).toContain('Completed in database; success unverified')
  expect(element.textContent).toContain('Agent identity unavailable')
  await act(async () => f.invalidate())
  expect(element.textContent).not.toContain('task-record')
})
it('drops a late response on Project switch and invalidation before it arrives', async () => {
  const f = fixture()
  let finish!: (v: LocalRunRecords) => void
  f.records.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  await read()
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-b" api={f.api} />))
  await act(async () => finish({ projectId: 'p-a', runId: 'run', status: 'revoked' }))
  expect(element.textContent).not.toContain('revoked')
  await read()
  expect(element.textContent).toContain('task-record')
  await act(async () => f.invalidate())
  expect(element.textContent).not.toContain('task-record')
})
it('distinguishes revoked, empty and errors, and rejects cross-project response data', async () => {
  const f = fixture()
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  const empty = await f.records({ projectId: 'p-a', runId: 'run' })
  if (empty.status !== 'ready') {
    throw new Error('Expected local record sample')
  }
  f.records.mockResolvedValueOnce({ ...empty, tasks: [] })
  await read()
  expect(element.textContent).toContain('No task records in this Run.')
  f.records.mockResolvedValueOnce({ projectId: 'p-a', runId: 'run', status: 'revoked' })
  await read()
  expect(element.textContent).toContain('revoked')
  f.records.mockRejectedValueOnce(new Error('private path'))
  await read()
  expect(element.textContent).toContain('could not be read')
  expect(element.textContent).not.toContain('private path')
  f.records.mockResolvedValueOnce({ projectId: 'p-b', runId: 'run', status: 'revoked' })
  await read()
  expect(element.textContent).not.toContain('revoked')
})

it('drops invalidated in-flight data and expires a visible snapshot without polling', async () => {
  const f = fixture()
  let finish!: (v: LocalRunRecords) => void
  f.records.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  await read()
  await act(async () => f.invalidate())
  await act(async () => finish({ projectId: 'p-a', runId: 'run', status: 'revoked' }))
  expect(element.textContent).not.toContain('revoked')
  vi.useFakeTimers()
  try {
    await read()
    expect(element.textContent).toContain('task-record')
    await act(async () => vi.advanceTimersByTime(15_000))
    expect(element.textContent).not.toContain('task-record')
    expect(element.textContent).toContain('snapshot expired')
    expect(f.records).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
