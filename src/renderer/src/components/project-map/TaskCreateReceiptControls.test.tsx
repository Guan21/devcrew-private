// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  IsolatedTaskReceiptApi,
  IsolatedTaskReceiptResult
} from '../../../../shared/isolated-task-create-receipt'
import { TaskCreateReceiptControls } from './TaskCreateReceiptControls'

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
  const ready: IsolatedTaskReceiptResult = {
    status: 'ready',
    authorization: 'injected_test_policy',
    receipt: {
      version: 1,
      projectId: 'p',
      runId: 'r',
      operationId: 'op',
      taskId: 'task',
      runIncarnation: 'inc',
      provenance: 'main_logical_task_create',
      committed: true
    }
  }
  const api: IsolatedTaskReceiptApi = {
    authorization: 'injected_test_policy',
    prepare: vi.fn(async () => ({ operationId: 'op' })),
    commit: vi.fn(async () => ready),
    read: vi.fn(async () => ready),
    revoke: vi.fn(async () => {}),
    onInvalidated: (listener) => {
      invalidate = listener
      return () => {
        invalidate = () => {}
      }
    }
  }
  return { api, ready, invalidate: () => invalidate() }
}
async function render(api: IsolatedTaskReceiptApi, projectId = 'p') {
  await act(async () =>
    root.render(<TaskCreateReceiptControls api={api} projectId={projectId} runId="r" />)
  )
}
async function click(action: string) {
  await act(async () =>
    element.querySelector<HTMLButtonElement>(`[data-task-receipt-${action}]`)!.click()
  )
}
async function spec() {
  await act(async () => {
    const input = element.querySelector('textarea')!
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'one logical task'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
it('creates only one exact operation and displays bounded logical-record semantics', async () => {
  const f = fixture()
  await render(f.api)
  await spec()
  await click('create')
  expect(f.api.prepare).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    runId: 'r',
    spec: 'one logical task'
  })
  expect(f.api.commit).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    runId: 'r',
    operationId: 'op'
  })
  expect(element.textContent).toContain('injected_test_policy')
  expect(element.textContent).toContain('Logical Task record committed: task')
  expect(element.textContent).toContain(
    'Agent identity unavailable. Execution identity unavailable.'
  )
  expect(element.querySelector<HTMLButtonElement>('[data-task-receipt-create]')!.disabled).toBe(
    true
  )
  await click('read')
  expect(f.api.read).toHaveBeenCalledExactlyOnceWith({
    projectId: 'p',
    runId: 'r',
    operationId: 'op'
  })
  await click('revoke')
  expect(element.textContent).not.toContain('record committed')
})
it('drops stale prepare after invalidation without committing or replaying', async () => {
  const f = fixture()
  let finish!: (value: { operationId: string }) => void
  vi.mocked(f.api.prepare).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await render(f.api)
  await spec()
  await click('create')
  await act(async () => f.invalidate())
  await act(async () => finish({ operationId: 'op' }))
  expect(f.api.commit).not.toHaveBeenCalled()
  expect(element.textContent).not.toContain('record committed')
  expect(f.api.revoke).toHaveBeenCalled()
  expect(element.querySelector<HTMLButtonElement>('[data-task-receipt-create]')!.disabled).toBe(
    true
  )
})
it('clears on scope switch and refuses cross-project or extra-field responses', async () => {
  const f = fixture()
  await render(f.api)
  await spec()
  vi.mocked(f.api.commit).mockResolvedValueOnce({
    ...f.ready,
    receipt: {
      ...(f.ready.status === 'ready' ? f.ready.receipt : {}),
      projectId: 'other',
      secret: 'private-path'
    }
  } as unknown as IsolatedTaskReceiptResult)
  await click('create')
  expect(element.textContent).not.toContain('private-path')
  expect(element.textContent).not.toContain('record committed')
  await render(f.api, 'other')
  expect(f.api.revoke).toHaveBeenCalled()
})
it('does not replay rejected commits and hides failures from thrown private messages', async () => {
  const f = fixture()
  vi.mocked(f.api.commit).mockRejectedValueOnce(new Error('private-path'))
  await render(f.api)
  await spec()
  await click('create')
  await click('create')
  expect(f.api.commit).toHaveBeenCalledOnce()
  expect(element.textContent).not.toContain('private-path')
  expect(element.textContent).toContain('unavailable')
})
it('clears displayed authority on API replacement and drops an invalidated commit result', async () => {
  const first = fixture(),
    second = fixture()
  await render(first.api)
  await spec()
  await click('create')
  expect(element.textContent).toContain('record committed')
  await render(second.api)
  expect(element.textContent).not.toContain('record committed')
  expect(first.api.revoke).toHaveBeenCalled()
  let finish!: (value: IsolatedTaskReceiptResult) => void
  vi.mocked(second.api.commit).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve
      })
  )
  await spec()
  await click('create')
  await act(async () => second.invalidate())
  await act(async () => finish(second.ready))
  expect(element.textContent).not.toContain('record committed')
})
it('rejects extra sensitive fields even in the correct scope and clears an unavailable reread', async () => {
  const f = fixture()
  await render(f.api)
  await spec()
  await click('create')
  const ready = f.ready
  if (ready.status !== 'ready') {
    throw new Error('expected ready fixture')
  }
  vi.mocked(f.api.read).mockResolvedValueOnce({
    ...ready,
    receipt: { ...ready.receipt, secret: 'private-path' }
  } as IsolatedTaskReceiptResult)
  await click('read')
  expect(element.textContent).not.toContain('record committed')
  expect(element.textContent).not.toContain('private-path')
  vi.mocked(f.api.read).mockResolvedValueOnce({ status: 'unavailable' })
  await click('read')
  expect(element.textContent).toContain('unavailable')
})
