// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { taskReceiptFixture } from '../../../../main/run-project-assignment/task-receipt-test-fixture'
import type { RunProjectAssignmentApi } from '../../../../shared/run-project-assignment'
import { LocalRunRecordsPanel } from './LocalRunRecordsPanel'

const cleanup: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) {
    await close()
  }
  vi.unstubAllGlobals()
})

async function fixture() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const f = await taskReceiptFixture()
  cleanup.push(f.close)
  const session = f.session(),
    taskReceiptApi = session.api()
  const element = document.createElement('div'),
    root = createRoot(element)
  document.body.append(element)
  cleanup.push(async () => {
    await act(async () => root.unmount())
    element.remove()
  })
  const api: RunProjectAssignmentApi = {
    options: async () => f.controller.options(f.event),
    select: async (args) => f.controller.select(f.event, args),
    mutate: (args) => f.controller.mutate(f.event, args),
    records: async (scope) => f.controller.records(f.event, scope)
  }
  await act(async () =>
    root.render(<LocalRunRecordsPanel projectId="p-a" api={api} taskReceiptApi={taskReceiptApi} />)
  )
  async function create() {
    await act(async () => {
      const input = element.querySelector<HTMLTextAreaElement>(
        '[aria-label="Logical Task specification"]'
      )!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        input,
        'private real writer specification'
      )
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () =>
      element.querySelector<HTMLButtonElement>('[data-task-receipt-create]')!.click()
    )
  }
  return { ...f, session, taskReceiptApi, element, root, api, create }
}

it('passes actual handler/SQLite/independent receipt through the real panel with injected authority labeled', async () => {
  const f = await fixture()
  await f.create()
  expect(f.count()).toBe(1)
  const task = f.observer.prepare('SELECT id FROM tasks').get()!.id as string
  expect(f.element.textContent).toContain('Isolated test authorization: injected_test_policy')
  expect(f.element.textContent).toContain(`Logical Task record committed: ${task}`)
  expect(f.element.textContent).toContain('Agent identity unavailable')
  expect(f.element.textContent).toContain('Execution identity unavailable')
  expect(
    Array.from(f.element.querySelectorAll('[role="status"]'))
      .map((node) => node.textContent)
      .join()
  ).not.toContain('private real writer specification')
  await act(async () =>
    f.element.querySelector<HTMLButtonElement>('[data-task-receipt-read]')!.click()
  )
  expect(f.count()).toBe(1)
  await act(async () =>
    f.element.querySelector<HTMLButtonElement>('[data-task-receipt-revoke]')!.click()
  )
  expect(f.element.textContent).not.toContain(`Logical Task record committed: ${task}`)
  expect(f.count()).toBe(1)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
})

it('clears actual committed receipt on Project switch without adopting it into the next Project', async () => {
  const f = await fixture()
  await f.create()
  expect(f.count()).toBe(1)
  const task = f.observer.prepare('SELECT id FROM tasks').get()!.id as string
  await act(async () =>
    f.root.render(
      <LocalRunRecordsPanel projectId="p-b" api={f.api} taskReceiptApi={f.taskReceiptApi} />
    )
  )
  expect(f.element.textContent).not.toContain(task)
  expect(f.observer.prepare('SELECT COUNT(*) AS n FROM task_create_receipts').get()!.n).toBe(0)
  expect(f.count()).toBe(1)
})
