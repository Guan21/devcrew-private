// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { buildHarness } from '../../../../shared/harness/builder'
import { desktopPlan, type DesktopPlan } from './desktop-plan'
import { LiveHarness } from './LiveHarness'
import { lastLiveRun, rememberLiveRun } from './live-run-link'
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
  rememberLiveRun(undefined)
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

it('removes stale tasks on disconnect and never replays an uncertain start', async () => {
  const stale = {
    ...view,
    phase: 'completed',
    tasks: [{ id: 'test', taskId: 'task_a', dispatchId: 'ctx_old', state: 'succeeded' }]
  }
  request
    .mockResolvedValueOnce(view)
    .mockRejectedValueOnce(new Error('uncertain'))
    .mockResolvedValueOnce(stale)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(view)
  await render()
  await act(async () => action()!.click())
  expect(action()).toBeNull()
  await tick()
  expect(container.textContent).toContain('ctx_old')
  await tick()
  expect(container.textContent).not.toContain('ctx_old')
  expect(action()).toBeNull()
  await tick()
  expect(request.mock.calls.filter(([input]) => input.type !== 'status')).toHaveLength(1)
})

it('withdraws the previous action during a stalled status read and ignores its late reply', async () => {
  let finish!: (value: HarnessView) => void
  const pending = new Promise<HarnessView>((resolve) => {
    finish = resolve
  })
  request
    .mockResolvedValueOnce(view)
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ ...view, phase: 'resumable' })
  await render()
  expect(action()?.dataset.harnessAction).toBe('start')
  await act(async () => vi.advanceTimersByTimeAsync(15_000).then(() => {}))
  expect(action()).toBeNull()
  await act(async () => finish(view))
  expect(action()).toBeNull()
  await tick()
  expect(action()?.dataset.harnessAction).toBe('resume')
  expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
})

async function liveFixture(repair = false) {
  const plan = await desktopPlan(
    JSON.stringify({
      ...buildHarness({
        agent: 'codex',
        reviewer: 'claude',
        goal: 'Build filters',
        acceptance: 'Verify empty results'
      }),
      ...(repair && {
        repair: { maxRounds: 1, spec: 'Repair missing state', retest: 'Check the fix' }
      })
    })
  )
  const current: HarnessView = {
    ...view,
    target: { ...target, digest: plan.digest },
    phase: 'running',
    tasks: [
      { id: 'implement', taskId: 'task_build', dispatchId: 'ctx_build', state: 'succeeded' },
      { id: 'test', taskId: 'task_test', dispatchId: 'ctx_test', state: 'running' },
      { id: 'review', taskId: 'task_review', state: 'queued' }
    ]
  }
  return { plan, current }
}
async function renderPlan(plan: DesktopPlan, selected: HarnessTarget) {
  await act(async () => root.render(<LiveHarness target={selected} plan={plan} />))
}

it('can return after switching to the coordinator without retaining approval or stale worker data', async () => {
  const { plan, current } = await liveFixture()
  const waiting = {
    ...current,
    runtimeId: 'instance_one',
    phase: 'ready',
    tasks: [],
    waitUntil: Date.now() + 60000
  }
  request.mockResolvedValueOnce(waiting).mockResolvedValueOnce(null)
  await renderPlan(plan, current.target)
  expect(action()?.dataset.harnessAction).toBe('start')
  const link = lastLiveRun()
  expect(link).toEqual({
    target: current.target,
    plan,
    runtimeId: waiting.runtimeId,
    executionDigest: waiting.executionDigest
  })
  await act(async () => root.render(null))
  await act(async () =>
    root.render(<LiveHarness plan={plan} target={current.target} returning={link} />)
  )
  expect(action()).toBeNull()
  expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
})

it('pins runtime and execution while polling the same target, including after a heartbeat gap', async () => {
  const { plan, current } = await liveFixture()
  const live = { ...current, runtimeId: 'instance_one' }
  request
    .mockResolvedValueOnce(live)
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...live, runtimeId: 'another' })
    .mockResolvedValueOnce({ ...live, executionDigest: 'b'.repeat(64) })
    .mockResolvedValueOnce(live)
  await renderPlan(plan, current.target)
  expect(action()?.dataset.harnessAction).toBe('pause')
  await act(async () => vi.advanceTimersByTimeAsync(1500).then(() => {}))
  expect(action()).toBeNull()
  await act(async () => vi.advanceTimersByTimeAsync(1500).then(() => {}))
  expect(action()).toBeNull()
  await act(async () => vi.advanceTimersByTimeAsync(1500).then(() => {}))
  expect(action()).toBeNull()
  await act(async () => vi.advanceTimersByTimeAsync(1500).then(() => {}))
  expect(action()?.dataset.harnessAction).toBe('pause')
  expect(lastLiveRun()?.runtimeId).toBe('instance_one')
})

async function expectCanvas() {
  await vi.waitFor(async () => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(container.querySelector('[role=tab][aria-selected=true]')?.textContent).toBe('Run')
  })
}

it('locks the approved version, associates dispatches with their own nodes and hides on contact loss', async () => {
  const { plan, current } = await liveFixture()
  request.mockResolvedValueOnce(current).mockRejectedValueOnce(new Error('offline'))
  await renderPlan(plan, current.target)
  await expectCanvas()
  const field = container.querySelector('textarea')!
  expect(field.readOnly).toBe(true)
  expect(field.value).toBe(plan.manifest.tasks[1].spec)
  expect(container.textContent).toContain('run_example · task_test · ctx_test')
  const rows = container.querySelectorAll<HTMLButtonElement>('[role=tabpanel] li button')
  expect(rows).toHaveLength(3)
  expect(rows[1].textContent).toContain('Running')
  expect(rows[2].textContent).toContain('Queued')
  act(() => rows[2].click())
  expect(container.textContent).toContain('run_example · task_review')
  expect(field.value).toBe(plan.manifest.tasks[2].spec)
  expect(container.querySelector('[role=checkbox]')).toBeNull()
  expect(request).toHaveBeenCalledTimes(1)
  await tick()
  expect(container.querySelector('[role=tab]')).toBeNull()
  expect(container.textContent).not.toContain('ctx_test')
})

it('keeps every diagnostic row without duplicate keys when task IDs collide', async () => {
  const { plan, current } = await liveFixture()
  const [build, test, review] = current.tasks
  const collision = { ...test, taskId: build.taskId }
  const errors = vi.spyOn(console, 'error')
  try {
    request
      .mockResolvedValueOnce({ ...current, tasks: [build, collision, collision, review] })
      .mockResolvedValueOnce(current)
    await renderPlan(plan, current.target)
    const diagnostics = () =>
      Array.from(container.querySelectorAll('li > code'), (row) => row.textContent)
    expect(diagnostics()).toEqual([
      'task_build · ctx_build',
      'task_build · ctx_test',
      'task_build · ctx_test',
      'task_review'
    ])
    expect(container.querySelector('[role=tab]')).toBeNull()
    expect(action()?.dataset.harnessAction).toBe('pause')
    await tick()
    expect(diagnostics()).toEqual(['task_build · ctx_build', 'task_test · ctx_test', 'task_review'])
    expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
    expect(errors).not.toHaveBeenCalled()
  } finally {
    errors.mockRestore()
  }
})

it('withdraws the canvas for an invalid dispatch, changed task ID, mismatched role or unknown status', async () => {
  const { plan, current } = await liveFixture()
  request.mockResolvedValueOnce(current)
  await renderPlan(plan, current.target)
  await expectCanvas()
  const altered = structuredClone(plan)
  altered.manifest.tasks[1].role = 'implement'
  await renderPlan(altered, current.target)
  expect(container.querySelector('[role=tab]')).toBeNull()
  await renderPlan(plan, current.target)
  await expectCanvas()
  const [build, test, review] = current.tasks
  for (const invalid of [
    { tasks: [build, { ...test, dispatchId: build.dispatchId }, review] },
    { tasks: [build, { ...test, taskId: build.taskId }, review] },
    { tasks: [build, { ...test, id: 'other' }, review] },
    { tasks: [build, { ...test, dispatchId: undefined }, review] },
    {
      phase: 'unverifiable',
      gap: 'stale_status',
      tasks: [build, { ...test, state: 'unverifiable' }, review]
    },
    { target: { ...current.target, digest: 'b'.repeat(64) } }
  ]) {
    request.mockResolvedValueOnce({ ...current, ...invalid })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500)
    })
    expect(container.querySelector('[role=tab]')).toBeNull()
  }
})

it('displays only validated repair nodes and the review decision rather than task completion', async () => {
  const { plan, current } = await liveFixture(true)
  current.tasks = [
    ...current.tasks.map((task) => ({
      ...task,
      state: 'succeeded' as const,
      dispatchId: task.dispatchId ?? 'ctx_review'
    })),
    { id: 'repair_1_fix', taskId: 'task_fix', dispatchId: 'ctx_fix', state: 'running' },
    { id: 'repair_1_test', taskId: 'task_retest', state: 'queued' },
    { id: 'repair_1_review', taskId: 'task_recheck', state: 'queued' }
  ]
  current.reviews = [
    { taskId: 'task_review', dispatchId: 'ctx_review', messageId: 'msg_1', verdict: 'repair' }
  ]
  request.mockResolvedValueOnce(current).mockResolvedValueOnce({ ...current, reviews: [] })
  await renderPlan(plan, current.target)
  await expectCanvas()
  const rows = container.querySelectorAll<HTMLButtonElement>('[role=tabpanel] li button')
  expect(rows).toHaveLength(6)
  expect(rows[2].textContent).toContain('Repair requested')
  expect(container.querySelector('textarea')!.value).toBe('Repair missing state')
  await tick()
  expect(container.querySelector('[role=tab]')).toBeNull()
})
it('requires matching Studio approval fields and a verified next node', async () => {
  const bound = {
    ...target,
    studioDigest: 'a'.repeat(64),
    studioModel: 'codex-model',
    studioPbiDigest: 'c'.repeat(64),
    studioReviewDigest: 'd'.repeat(64)
  }
  const plan = await desktopPlan(
    JSON.stringify(
      buildHarness({ goal: 'Test', acceptance: 'Check', agent: 'codex', reviewer: 'codex' })
    )
  )
  const lock = vi.fn()
  const ready = { ...view, maxStarts: 1, studioNext: plan.manifest.tasks[0].id, target: bound }
  request
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...ready, target: { ...bound, studioModel: 'other' } })
    .mockResolvedValueOnce({ ...ready, studioNext: 'fake' })
    .mockResolvedValueOnce(ready)
    .mockResolvedValue(null)
  await act(async () => root.render(<LiveHarness target={bound} plan={plan} onLock={lock} />))
  expect(request.mock.calls[0][0].target).toEqual(bound)
  expect(action()).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  expect(action()).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  expect(action()).toBeNull()
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  expect(action()?.dataset.harnessAction).toBe('start')
  expect(lock).toHaveBeenLastCalledWith(true)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1500)
  })
  expect(action()).toBeNull()
  expect(lock).toHaveBeenLastCalledWith(true)
})
it('directs a human to the worker tab and never approves input from the live panel', async () => {
  request.mockResolvedValue({
    ...view,
    phase: 'unverifiable',
    gap: 'attention',
    tasks: [{ id: 'implement', taskId: 'task_real', dispatchId: 'ctx_real', state: 'unverifiable' }]
  })
  await render()
  expect(container.textContent).toContain('Worker needs attention')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('approval or input')
  expect(container.textContent).toContain('ctx_real')
  expect(action()).toBeNull()
  expect(request.mock.calls).toEqual([[{ type: 'status', target }]])
})

it('expires an unapproved decision locally and ignores delayed polls that still include it', async () => {
  request.mockResolvedValue({
    ...view,
    waitUntil: Date.now() + 2000,
    runtimeId: 'runtime_test',
    appVersion: '1.4.197-beta.6'
  })
  await render()
  expect(container.textContent).toContain('1.4.197-beta.6')
  expect(container.textContent).toContain('runtime_test')
  expect(container.textContent).toContain('0:02')
  await tick()
  expect(container.textContent).toContain('Start approval expired')
  expect(action()).toBeNull()
  expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
})

it('explains approval renewal and limits the request to the selected task and revision', async () => {
  const { plan, current } = await liveFixture()
  request.mockResolvedValue({
    ...current,
    phase: 'resumable',
    pauseReason: 'start_limit',
    next: 'test',
    maxStarts: 1,
    tasks: [
      current.tasks[0],
      { id: 'test', taskId: 'task_test', state: 'queued' },
      current.tasks[2]
    ],
    modifiedFiles: ['orders.mjs']
  })
  await renderPlan(plan, current.target)
  expect(container.textContent).toContain('Next approval')
  expect(container.textContent).toContain('orders.mjs')
  expect(container.textContent).toContain(plan.manifest.tasks[1].spec)
  expect(action()?.dataset.harnessAction).toBe('resume')
})

it('identifies a blocked task and removes its worker link when fresh status is unavailable', async () => {
  const { plan, current } = await liveFixture()
  const blocked = {
    ...current,
    phase: 'blocked',
    attention: 'approval',
    attentionTaskId: 'task_test',
    attentionSessionId: 'worker-session',
    runtimeId: 'runtime_test',
    waitUntil: Date.now() + 20000
  }
  request
    .mockResolvedValueOnce(blocked)
    .mockResolvedValueOnce({ ...blocked, attentionTaskId: 'task_missing' })
    .mockResolvedValue(null)
  await renderPlan(plan, current.target)
  expect(container.textContent).toContain('Waiting for command approval')
  expect(container.textContent).toContain('ctx_test')
  expect(container.querySelector('[data-harness-worker]')?.textContent).toContain('Open worker')
  expect(action()).toBeNull()
  await tick()
  expect(container.querySelector('[data-harness-worker]')).toBeNull()
  await tick()
  expect(container.textContent).not.toContain('ctx_test')
  expect(request.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
})

it('keeps a nonzero test exit visible and never credits another dispatch', async () => {
  const { plan, current } = await liveFixture()
  const failed = {
    ...current,
    testResult: { dispatchId: 'ctx_test', exitCode: 1, passed: 3, failed: 1 }
  }
  request.mockResolvedValueOnce(failed).mockResolvedValueOnce({
    ...failed,
    testResult: { ...failed.testResult, dispatchId: 'ctx_build' }
  })
  await renderPlan(plan, current.target)
  expect(container.textContent).toContain('3 passed · 1 failed · Exit code 1')
  await tick()
  expect(container.textContent).not.toContain('Exit code 1')
})
it('cannot approve a different instance or changed execution from a worker return link', async () => {
  const { plan, current } = await liveFixture()
  const link = {
    plan,
    target: current.target,
    executionDigest: current.executionDigest,
    runtimeId: 'instance_one'
  }
  request
    .mockResolvedValueOnce({ ...current, runtimeId: 'instance_two' })
    .mockResolvedValueOnce({
      ...current,
      runtimeId: 'instance_one',
      executionDigest: 'b'.repeat(64)
    })
    .mockResolvedValueOnce({ ...current, runtimeId: 'instance_one' })
  await act(async () =>
    root.render(<LiveHarness plan={plan} target={current.target} returning={link} />)
  )
  expect(action()).toBeNull()
  await tick()
  expect(action()).toBeNull()
  await tick()
  expect(action()?.dataset.harnessAction).toBe('pause')
})
