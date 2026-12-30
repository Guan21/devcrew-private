import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { DesktopApproval } from './connection-approval'
import { connectDesktop } from './connect'
import { executionTarget, readHarnessPlan } from './plan'
import { fixture, root, target } from './supervise.test-support'

vi.mock('node:timers/promises', () => ({
  setTimeout: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
}))
const stderr = vi.spyOn(console, 'error').mockImplementation(() => {})
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  stderr.mockClear()
})

const task = { id: 'make', taskId: 'task_0', dispatchId: 'ctx_A', state: 'running' as const }
const other = { id: 'test', taskId: 'task_1', dispatchId: 'ctx_B', state: 'running' as const }
const waiting = {
  run: target.run,
  status: 'running',
  reason: 'human_input',
  attention: 'approval' as const,
  attentionTaskId: task.taskId,
  tasks: [other, task],
  modifiedFiles: ['secret'],
  details: 'private'
}
function show(approval: DesktopApproval, state: unknown) {
  const { waitUntil } = approval.inspect('blocked', state)
  approval.accept('blocked', 'wait')
  return waitUntil
}

it.each(['approval', 'input', 'guidance'])(
  'immediately directs %s to the identified Worker and keeps the same clock',
  (attention) => {
    const approval = new DesktopApproval(target.run, true)
    const state = { ...waiting, attention }
    const first = show(approval, state)
    const line = stderr.mock.calls[0]?.[0]
    expect(line).toContain('DevCrew')
    expect(line).toMatch(/open.*Worker/i)
    for (const field of ['10:00', target.run, attention, task.id, task.taskId, task.dispatchId]) {
      expect(line).toContain(field)
    }
    expect(line).toMatch(/after .*expir/i)
    expect(line).not.toMatch(/secret|private|ctx_B|task_1/)
    vi.advanceTimersByTime(5000)
    expect(show(approval, state)).toBe(first)
    expect(stderr).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(55000)
    expect(show(approval, state)).toBe(first)
    expect(stderr).toHaveBeenCalledTimes(2)
    expect(stderr.mock.calls[1][0]).toContain('9:00')
    expect(console.log).not.toHaveBeenCalled()
  }
)

it('announces changed attention promptly, without repeating every poll', () => {
  const approval = new DesktopApproval(target.run, true)
  show(approval, { run: target.run, status: 'running', tasks: [task] })
  expect(stderr.mock.calls[0]?.[0]).toMatch(/worker progress/i)
  expect(stderr.mock.calls[0]?.[0]).not.toMatch(/approv|input|guidance/i)
  show(approval, waiting)
  expect(stderr.mock.calls[1]?.[0]).toContain('approval')
  for (let i = 0; i < 25; i++) {
    show(approval, { ...waiting, attention: i % 2 ? 'approval' : 'input' })
  }
  expect(stderr.mock.calls.flat().join(' ')).toContain('input')
  expect(stderr.mock.calls.length).toBeLessThanOrEqual(4)
})

it.each([
  { status: 'paused' },
  { run: 'run_other' },
  { attention: 'rogue' },
  { reason: 'bad' },
  { attentionTaskId: 'task_2' },
  { tasks: [task, task] },
  { tasks: [task, { ...other, dispatchId: task.dispatchId }] },
  { tasks: [{ ...task, state: 'succeeded' }] },
  { tasks: [{ ...task, dispatchId: 'ctx_unsafe\u001b[0m' }] },
  { tasks: [{ ...task, id: 'invalid \n detail' }] }
])('does not print unbound or unsafe Worker details %#', (patch) => {
  const approval = new DesktopApproval(target.run, true)
  show(approval, { ...waiting, ...patch })
  expect(stderr).toHaveBeenCalledOnce()
  expect(stderr.mock.calls[0][0]).not.toMatch(
    /approv|input|guidance|secret|private|ctx_|task_|rogue|detail|run_other/i
  )
})

it.each([true, false])(
  'times out without stale Worker evidence or any mutation (waiting=%s)',
  async (active) => {
    const f = fixture(() => 'wait')
    const checkpoint = mkdtempSync(join(root, 'worker-wait-'))
    const plan = readHarnessPlan(root, target.file)
    const flags = new Map(Object.entries({ ...target, checkpoint, digest: plan.digest }))
    const context = { cwd: root, json: true, flags, client: f.client }
    let changed = false
    const execute = vi.fn(async (_flags: unknown, _mode: string) =>
      !changed
        ? waiting
        : active
          ? { ...waiting, attention: 'input' as const, attentionTaskId: other.taskId }
          : { status: 'running', tasks: [task], run: target.run }
    )
    const outcome = connectDesktop(context, plan, executionTarget(context, plan), execute).catch(
      (error: unknown) => error
    )
    await vi.advanceTimersByTimeAsync(2000)
    changed = true
    await vi.advanceTimersByTimeAsync(600000)
    const error = await outcome
    expect(error).toMatchObject({
      code: 'harness_control_unavailable',
      message: expect.stringMatching(
        /worker progress.*may continue.*checkpoint.*[Dd]o not repeat dispatches/
      ),
      data: { reason: 'worker_wait_timeout', phase: 'blocked', timeoutMs: 600000, run: target.run }
    })
    expect((error as Error).message).not.toMatch(/terminal command|secret|private|ctx_A/i)
    expect((error as { data: unknown }).data).toEqual({
      reason: 'worker_wait_timeout',
      phase: 'blocked',
      timeoutMs: 600000,
      run: target.run,
      ...(active
        ? {
            lastWorkerWait: {
              attention: 'input',
              node: other.id,
              taskId: other.taskId,
              dispatchId: other.dispatchId
            }
          }
        : {})
    })
    if (active) {
      expect((error as Error).message).toContain(other.dispatchId)
    }
    expect(stderr.mock.calls.length).toBeLessThanOrEqual(12)
    expect(execute.mock.calls.every(([, mode]) => mode === 'status')).toBe(true)
    expect(f.launches).toHaveLength(0)
    expect(console.log).not.toHaveBeenCalled()
  }
)

it('uses the latest status read at the deadline without an extra pulse or a renewed clock', () => {
  const approval = new DesktopApproval(target.run, true)
  show(approval, waiting)
  vi.advanceTimersByTime(600000)
  const latest = { ...waiting, attention: 'input', attentionTaskId: other.taskId }
  expect(() => approval.inspect('blocked', latest)).toThrow(/ctx_B/)
  expect(stderr).toHaveBeenCalledOnce()
})
