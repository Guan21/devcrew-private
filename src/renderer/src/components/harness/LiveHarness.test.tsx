// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { LiveHarness } from './LiveHarness'
import type { HarnessTarget, HarnessView } from '../../../../shared/harness/control'

let root: Root
let container: HTMLDivElement
const request = vi.fn()
const target: HarnessTarget = {
  run: 'run_example',
  digest: 'a'.repeat(64),
  maxParallel: 1,
  worktree: 'identity:wt2:local:qa'
}
const view: HarnessView = {
  target,
  sessionId: 'one',
  revision: 'r1',
  phase: 'ready',
  executionDigest: 'a'.repeat(64),
  tasks: [],
  maxStarts: 2,
  maxMinutes: 5,
  queued: null,
  history: []
}
beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  vi.stubGlobal('api', { harnessControl: { request } })
  container = document.createElement('div')
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  request.mockReset()
})
async function render() {
  await act(async () => root.render(<LiveHarness target={target} />))
}
async function tick() {
  await act(async () => vi.advanceTimersByTimeAsync(2100).then(() => {}))
}
function action() {
  return container.querySelector<HTMLButtonElement>('[data-harness-action]')
}
it('waits for an explicit click and only submits the current proposal once', async () => {
  request.mockResolvedValueOnce(view).mockResolvedValueOnce({ ...view, queued: 'start' })
  await render()
  expect(request.mock.calls).toEqual([[{ type: 'status', target }]])
  expect(action()?.dataset.harnessAction).toBe('start')
  await act(async () => {
    action()!.click()
    action()!.click()
  })
  expect(request).toHaveBeenCalledTimes(2)
  expect(request.mock.calls[1][0]).toEqual({
    type: 'start',
    target,
    sessionId: 'one',
    revision: 'r1'
  })
  expect(action()?.disabled).toBe(true)
})
it('disables actions on contact loss and recovers without stale permissions', async () => {
  request
    .mockResolvedValueOnce({ ...view, phase: 'running' })
    .mockRejectedValueOnce(new Error('private'))
    .mockResolvedValueOnce({ ...view, revision: 'r2', phase: 'resumable' })
  await render()
  expect(action()?.dataset.harnessAction).toBe('pause')
  await tick()
  expect(action()).toBeNull()
  expect(container.textContent).not.toContain('private')
  await tick()
  expect(action()?.dataset.harnessAction).toBe('resume')
})
it('shows completion and dispatch evidence without an action', async () => {
  request.mockResolvedValue({
    ...view,
    phase: 'completed',
    tasks: [{ id: 'build', taskId: 'task_one', dispatchId: 'ctx_first', state: 'succeeded' }]
  })
  await render()
  expect(container.textContent).toContain('ctx_first')
  expect(action()).toBeNull()
})
it('never accepts a different run', async () => {
  request.mockResolvedValue({ ...view, target: { ...target, run: 'run_other' } })
  await render()
  expect(action()).toBeNull()
})
it('keeps an unverifiable worker distinct from success or a resumable pause', async () => {
  request.mockResolvedValue({ ...view, phase: 'unverifiable', gap: 'missing_status' })
  await render()
  expect(container.textContent).toContain('Worker status unverified')
  expect(container.textContent).toContain('missing_status')
  expect(action()).toBeNull()
})
it('separates the next allowance from the total estimate and shows receipt references', async () => {
  request.mockResolvedValue({
    ...view,
    phase: 'resumable',
    maxUsdCents: 45,
    totalEstimatedUsdCents: 60,
    reviews: [{ taskId: 'task_1', dispatchId: 'ctx_1', messageId: 'msg_1', verdict: 'repair' }]
  })
  await render()
  expect(container.textContent).toContain('45¢ per approval')
  expect(container.textContent).toContain('60¢ cumulative')
  expect(container.textContent).toContain('msg_1')
})
