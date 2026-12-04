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
      taskRecords: 'unavailable',
      taskRecordsReason: 'missing_task_project_authority'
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

it('waits for the application document load before its initial Main read', async () => {
  const f = fixture(),
    options = vi.spyOn(f.api, 'options')
  const descriptor = Object.getOwnPropertyDescriptor(document, 'readyState')
  vi.useFakeTimers()
  try {
    Object.defineProperty(document, 'readyState', { configurable: true, value: 'loading' })
    await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
    expect(options).not.toHaveBeenCalled()
    await act(async () => {
      window.dispatchEvent(new Event('load'))
      vi.runOnlyPendingTimers()
    })
    expect(options).toHaveBeenCalledOnce()
    expect(element.querySelector('[data-read-local-records]')).not.toBeNull()
  } finally {
    if (descriptor) {
      Object.defineProperty(document, 'readyState', descriptor)
    } else {
      Reflect.deleteProperty(document, 'readyState')
    }
    options.mockRestore()
    vi.useRealTimers()
  }
})
it('consumes a recorded Run while distinguishing unavailable Task authority from empty data', async () => {
  const f = fixture()
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  await read()
  expect(f.records).toHaveBeenCalledExactlyOnceWith({ projectId: 'p-a', runId: 'run' })
  expect(element.textContent).toContain('user_declared')
  expect(element.textContent).toContain('Run record exists in the local database')
  expect(element.textContent).toContain('Task records unavailable')
  expect(element.textContent).toContain('Run declaration does not authorize Task data')
  expect(element.textContent).not.toContain('No task records')
  expect(element.textContent).toContain('Agent identity unavailable')
  await act(async () => f.invalidate())
  expect(element.textContent).not.toContain('Run record exists')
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
  expect(element.textContent).toContain('Run record exists')
  await act(async () => f.invalidate())
  expect(element.textContent).not.toContain('Run record exists')
})
it('distinguishes revoked, unavailable and errors, and rejects legacy Task or cross-project payloads', async () => {
  const f = fixture()
  await act(async () => root.render(<LocalRunRecordsPanel projectId="p-a" api={f.api} />))
  const empty = await f.records({ projectId: 'p-a', runId: 'run' })
  if (empty.status !== 'ready') {
    throw new Error('Expected local record sample')
  }
  f.records.mockResolvedValueOnce({
    ...empty,
    tasks: [{ taskId: 'legacy-leaked-task', recordedStatus: 'completed' }]
  } as unknown as LocalRunRecords)
  await read()
  expect(element.textContent).toContain('could not be read')
  expect(element.textContent).not.toContain('legacy-leaked-task')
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
    expect(element.textContent).toContain('Run record exists')
    await act(async () => vi.advanceTimersByTime(15_000))
    expect(element.textContent).not.toContain('Run record exists')
    expect(element.textContent).toContain('snapshot expired')
    expect(f.records).toHaveBeenCalledTimes(2)
  } finally {
    vi.useRealTimers()
  }
})
