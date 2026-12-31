// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildHarness } from '../../../../shared/harness/builder'
import type { HarnessApprovalNotice } from '../../../../shared/harness/control'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { LiveHarness } from './LiveHarness'
import { lastLiveRun, rememberLiveRun } from './live-run-link'
import HarnessApprovals from './HarnessApprovals'

let root: Root
let host: HTMLDivElement
let plan: DesktopPlan
let notice: HarnessApprovalNotice
let change: () => void
const pending = vi.fn()
const request = vi.fn()
const requestRetry = vi.fn()
const unsubscribe = vi.fn()
const button = (name: string) =>
  Array.from(host.querySelectorAll('button')).find((el) => el.textContent?.includes(name))
const action = () => host.querySelector<HTMLButtonElement>('[data-harness-action]')
async function changePending() {
  await act(async () => {
    change()
  })
}
async function mount(inline = false) {
  await act(async () =>
    root.render(
      <>
        {inline && <LiveHarness target={notice.view.target} plan={plan} />}
        <HarnessApprovals />
      </>
    )
  )
}
async function waitForAction() {
  await vi.waitFor(async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(action()).toBeTruthy()
  })
}
beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  vi.useFakeTimers()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  plan = await desktopPlan(
    JSON.stringify(
      buildHarness({
        agent: 'codex',
        reviewer: 'codex',
        goal: 'PBI-042',
        acceptance: 'Clear stale orders'
      })
    )
  )
  notice = {
    manifest: plan.content,
    view: {
      target: {
        run: 'run_one',
        digest: plan.digest,
        worktree: 'identity:wt2:local:one',
        maxParallel: 1
      },
      executionDigest: '1'.repeat(64),
      runtimeId: 'runtime-one',
      sessionId: 'session-one',
      revision: 'rev-one',
      phase: 'ready',
      waitUntil: Date.now() + 60000,
      next: 'implement',
      tasks: [],
      maxStarts: 1,
      maxMinutes: 10,
      history: [],
      queued: null
    }
  }
  pending.mockResolvedValue([notice])
  request.mockResolvedValue(notice.view)
  requestRetry.mockResolvedValue(true)
  vi.stubGlobal('api', {
    harnessControl: {
      request,
      pending,
      requestRetry,
      onPendingChange: (notify: () => void) => {
        change = notify
        return unsubscribe
      }
    }
  })
})
afterEach(() => {
  act(() => root.unmount())
  rememberLiveRun(undefined)
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})
it('discovers without stealing focus and never submits until explicitly clicked', async () => {
  const input = document.createElement('input')
  document.body.append(input)
  input.focus()
  await mount()
  await waitForAction()
  expect(document.activeElement).toBe(input)
  input.remove()
  expect(host.textContent).toContain('PBI-042')
  expect(host.textContent).toContain('identity:wt2:local:one')
  expect(host.textContent).toContain('implement')
  expect(request.mock.calls.every(([r]) => r.type === 'status')).toBe(true)
  await act(async () => action()!.click())
  expect(request.mock.calls.filter(([r]) => r.type === 'start')).toEqual([
    [{ type: 'start', target: notice.view.target, sessionId: 'session-one', revision: 'rev-one' }]
  ])
  expect(requestRetry).not.toHaveBeenCalled()
})
it.each(['start', 'resume'] as const)(
  'lets the user return to a run after confirming %s from a global notice',
  async (type) => {
    if (type === 'resume') {
      notice.view.phase = 'resumable'
      notice.view.next = 'test'
    }
    await mount()
    await waitForAction()
    expect(lastLiveRun()).toBeUndefined()
    request.mockResolvedValueOnce({ ...notice.view, revision: 'queued', queued: type })
    await act(async () => action()!.click())
    pending.mockResolvedValue([])
    await changePending()
    expect(action()).toBeNull()
    const link = lastLiveRun()
    expect(link).toEqual({
      target: notice.view.target,
      plan,
      runtimeId: 'runtime-one',
      executionDigest: notice.view.executionDigest
    })
    request.mockResolvedValue({
      ...notice.view,
      phase: 'running',
      revision: 'new',
      next: undefined,
      waitUntil: undefined
    })
    await act(async () =>
      root.render(<LiveHarness target={link!.target} plan={link!.plan} returning={link} />)
    )
    expect(action()?.dataset.harnessAction).toBe('pause')
    expect(request.mock.calls.filter(([input]) => input.type !== 'status')).toHaveLength(1)
  }
)
it.each(['cancel', 'other runtime', 'not queued', 'other session', 'other execution'] as const)(
  'does not retain a global request after %s',
  async (reason) => {
    await mount()
    await waitForAction()
    const accepted = { ...notice.view, queued: 'start', revision: 'new' }
    const reply = {
      cancel: null,
      'other runtime': { ...accepted, runtimeId: 'foreign' },
      'not queued': { ...accepted, queued: null },
      'other session': { ...accepted, sessionId: 'different' },
      'other execution': { ...accepted, executionDigest: 'b'.repeat(64) }
    }[reason]
    request.mockResolvedValueOnce(reply)
    await act(async () => action()!.click())
    expect(lastLiveRun()).toBeUndefined()
  }
)
it('does not overwrite a different run selected while a confirmation was open', async () => {
  await mount()
  await waitForAction()
  const another = {
    target: { ...notice.view.target, run: 'run_second' },
    plan,
    runtimeId: 'runtime-two',
    executionDigest: 'c'.repeat(64)
  }
  request.mockImplementationOnce(async () => {
    rememberLiveRun(another)
    return { ...notice.view, revision: 'new', queued: 'start' }
  })
  await act(async () => action()!.click())
  expect(lastLiveRun()).toBe(another)
})
it('keeps a repeated request collapsed and exposes new runs without auto approval', async () => {
  await mount()
  await waitForAction()
  const toggle = host.querySelector<HTMLButtonElement>('button[aria-expanded]')!
  await act(async () => toggle.click())
  await changePending()
  expect(action()).toBeNull()
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  await act(async () => toggle.click())
  await waitForAction()
  await act(async () => toggle.click())
  const other = {
    ...notice,
    view: {
      ...notice.view,
      sessionId: 'second',
      revision: 'two',
      target: { ...notice.view.target, run: 'run_two' }
    }
  }
  pending.mockResolvedValue([notice, other])
  await changePending()
  await vi.waitFor(() => expect(button('run_two')).toBeTruthy())
  request.mockResolvedValue(other.view)
  await act(async () => button('run_two')!.click())
  await waitForAction()
  expect(host.textContent).toContain('run_two')
  expect(request.mock.calls.every(([r]) => r.type === 'status')).toBe(true)
})
it('suppresses duplicate inline decisions and rejects mismatched live revisions', async () => {
  await mount(true)
  await waitForAction()
  expect(host.querySelector('[data-harness-approvals]')).toBeNull()
  request.mockResolvedValue({ ...notice.view, revision: 'superseded' })
  await mount()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000)
  })
  expect(action()).toBeNull()
})
it('rechecks a retry as a new request and never starts a worker on expiry', async () => {
  const expired = {
    ...notice,
    view: { ...notice.view, waitUntil: Date.now() - 100 },
    retryUntil: Date.now() + 4000
  }
  pending.mockResolvedValue([expired])
  await mount()
  await vi.waitFor(() => expect(button('Request more time')).toBeTruthy())
  expect(action()).toBeNull()
  await act(async () => button('Request more time')!.click())
  expect(requestRetry).toHaveBeenCalledExactlyOnceWith({
    target: expired.view.target,
    sessionId: 'session-one',
    revision: 'rev-one'
  })
  expect(request).not.toHaveBeenCalled()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5100)
  })
  expect(button('Request more time')).toBeFalsy()
})
it('rejects mismatched manifests, clears disconnected actions and ignores late reads', async () => {
  pending.mockResolvedValueOnce([
    { ...notice, manifest: notice.manifest.replace('PBI-042', 'other') }
  ])
  await mount()
  expect(action()).toBeNull()
  await changePending()
  await waitForAction()
  const old = Promise.withResolvers<HarnessApprovalNotice[]>()
  pending.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('private'))
  await changePending()
  await changePending()
  await act(async () => old.resolve([notice]))
  expect(action()).toBeNull()
  expect(host.textContent).not.toContain('private')
})
it('does not query pending approvals from web or corporate builds', async () => {
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'corporate')
  await mount()
  expect(pending).not.toHaveBeenCalled()
  vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  await mount()
  expect(pending).not.toHaveBeenCalled()
})
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

it.each(['empty', 'rejected', 'timeout'])(
  'recovers after an initial %s read even if the notification was lost',
  async (failure) => {
    const late = Promise.withResolvers<HarnessApprovalNotice[]>()
    if (failure === 'timeout') {
      pending.mockReturnValueOnce(late.promise)
    } else if (failure === 'rejected') {
      pending.mockRejectedValueOnce(new Error('disconnected'))
    } else {
      pending.mockResolvedValueOnce([])
    }
    await mount()
    if (failure === 'timeout') {
      await advance(5000)
    }
    await advance(14999)
    expect(pending).toHaveBeenCalledTimes(1)
    expect(action()).toBeNull()
    await advance(1)
    expect(pending).toHaveBeenCalledTimes(2)
    await waitForAction()
    await act(async () => late.resolve([]))
    expect(action()).toBeTruthy()
    expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
    expect(requestRetry).not.toHaveBeenCalled()
  }
)

it('coalesces event bursts behind slow reads, discards their stale replies and stops on unmount', async () => {
  const first = Promise.withResolvers<HarnessApprovalNotice[]>()
  const second = Promise.withResolvers<HarnessApprovalNotice[]>()
  pending.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await mount()
  await changePending()
  await act(async () => {
    for (let i = 0; i < 50; i++) {
      change()
    }
  })
  expect(pending.mock.calls.length).toBeLessThanOrEqual(2)
  await act(async () => first.resolve([]))
  await act(async () => second.resolve([]))
  await waitForAction()
  expect(pending).toHaveBeenCalledTimes(3)
  await act(async () => root.render(null))
  expect(unsubscribe).toHaveBeenCalledOnce()
  await advance(60000)
  expect(pending).toHaveBeenCalledTimes(3)
})

it('refreshes immediately when a notice interrupts the idle interval', async () => {
  pending.mockResolvedValueOnce([])
  await mount()
  await advance(1000)
  await changePending()
  await waitForAction()
  expect(pending).toHaveBeenCalledTimes(2)
})

it('does not re-render an idle queue or stack calls for two hung IPC reads', async () => {
  const rendered = vi.fn()
  pending.mockResolvedValue([])
  await act(async () =>
    root.render(
      <Profiler id="queue" onRender={rendered}>
        <HarnessApprovals />
      </Profiler>
    )
  )
  const initial = rendered.mock.calls.length
  await advance(45000)
  expect(pending).toHaveBeenCalledTimes(4)
  expect(rendered).toHaveBeenCalledTimes(initial)
  const first = Promise.withResolvers<HarnessApprovalNotice[]>()
  const second = Promise.withResolvers<HarnessApprovalNotice[]>()
  pending.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  await changePending()
  await advance(90000)
  expect(pending).toHaveBeenCalledTimes(6)
  await act(async () => first.resolve([notice]))
  expect(pending).toHaveBeenCalledTimes(7)
  await act(async () => second.resolve([notice]))
  expect(action()).toBeNull()
  expect(request).not.toHaveBeenCalled()
})
function waitingWorker(attention: 'approval' | 'input'): HarnessApprovalNotice {
  return {
    ...notice,
    view: {
      ...notice.view,
      phase: 'blocked',
      next: undefined,
      revision: 'revision-wait',
      attention,
      attentionTaskId: 'task_impl',
      attentionSessionId: 'worker-session',
      tasks: [
        { id: 'implement', taskId: 'task_impl', state: 'running', dispatchId: 'ctx_impl' },
        { id: 'test', taskId: 'task_test', state: 'queued' },
        { id: 'review', taskId: 'task_review', state: 'queued' }
      ]
    }
  }
}

it.each(['approval', 'input'] as const)(
  'replaces start with a bound worker %s request without launch actions',
  async (attention) => {
    await mount()
    await waitForAction()
    const waiting = waitingWorker(attention)
    pending.mockResolvedValue([waiting])
    request.mockResolvedValue(waiting.view)
    await changePending()
    await vi.waitFor(() => expect(button('Open worker')).toBeTruthy())
    expect(host.textContent).toContain(
      attention === 'approval' ? 'Waiting for command approval' : 'Waiting for your input'
    )
    expect(host.textContent).toContain('ctx_impl')
    expect(host.textContent).not.toContain('confirm in the native dialog')
    expect(action()).toBeNull()
    expect(button('Request more time')).toBeFalsy()
    expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
    expect(requestRetry).not.toHaveBeenCalled()
    await advance(61000)
    expect(button('Open worker')).toBeFalsy()
  }
)

it('rejects invalid task, dispatch, request, deadline and session bindings before display', async () => {
  const waiting = waitingWorker('approval')
  const { view } = waiting
  const [running, test, review] = view.tasks
  const invalid = [
    { attention: undefined },
    { attention: 'guidance' },
    { attention: 'human_input' },
    { attentionTaskId: 'task_test' },
    { attentionSessionId: undefined },
    { next: 'test' },
    { studioNext: 'test' },
    { queued: 'start' },
    { gap: 'attention' },
    { runtimeId: '' },
    { waitUntil: Date.now() - 100 },
    { waitUntil: Date.now() + 700000 },
    { tasks: [{ ...running, dispatchId: undefined }, test, review] },
    { tasks: [{ ...running, state: 'succeeded' }, test, review] },
    { tasks: [{ ...running, id: 'unknown' }, test, review] },
    { tasks: [running, { ...test, taskId: 'task_impl' }, review] },
    { tasks: [running, { ...test, dispatchId: 'ctx_impl', state: 'running' }, review] }
  ]
  pending.mockResolvedValue([
    ...invalid.map((patch) => ({ ...waiting, view: { ...view, ...patch } })),
    { ...waiting, view: { ...view, waitUntil: Date.now() - 100 }, retryUntil: Date.now() + 30000 },
    waiting
  ])
  request.mockResolvedValue(view)
  await mount()
  // The queue suppresses duplicate runs. Only the valid notice may reach the queue.
  await vi.waitFor(() => expect(button('Open worker')).toBeTruthy())
  expect(action()).toBeNull()
  expect(requestRetry).not.toHaveBeenCalled()
})

it('withdraws the worker link if the bound session changes without a revision update', async () => {
  const waiting = waitingWorker('approval')
  pending.mockResolvedValue([waiting])
  request.mockResolvedValue(waiting.view)
  await mount()
  await vi.waitFor(() => expect(button('Open worker')).toBeTruthy())
  request.mockResolvedValue({ ...waiting.view, attentionSessionId: 'replacement' })
  await advance(1600)
  expect(button('Open worker')).toBeFalsy()
  expect(action()).toBeNull()
})
