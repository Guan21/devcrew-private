import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { pollWorker, updateHeartbeat } from './devcrew-local-codex-watch.mjs'
import { executeJournaledTask } from './devcrew-local-codex-journal.mjs'

const roots = []
const workerSha = 'b'.repeat(40)
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'worker-status-'))
  roots.push(home)
  const command = vi.fn(async (bin, args) => {
    if (bin === 'gh') {
      return '[[]]'
    }
    return args.includes('HEAD') ? workerSha : ''
  })
  return {
    home,
    root: home,
    options: { workerSha, publish: false },
    command,
    parseTask: () => null,
    selectTasks: () => [],
    runTask: vi.fn()
  }
}
const session = (f) => JSON.parse(readFileSync(join(f.home, 'session.json'), 'utf8'))

it.each([false, true])(
  'restores terminal failure after a crash before health (delivered=%j)',
  async (published) => {
    const f = fixture()
    const task = { id: 'crashed-repair', sha: 'a'.repeat(40), workerSha }
    const item = await executeJournaledTask(f.home, task, workerSha, async () => ({
      version: 2,
      task: JSON.stringify(task),
      id: task.id,
      sha: task.sha,
      workerSha,
      passed: false,
      published,
      steps: []
    }))
    const before = readFileSync(item.path, 'utf8')
    writeFileSync(
      join(f.home, 'session.json'),
      JSON.stringify({
        workerSha,
        state: 'running',
        task: task.id,
        lastTask: { id: 'older-task', result: 'PASS' }
      })
    )
    await pollWorker(f)
    await pollWorker(f)
    expect(session(f)).toMatchObject({
      state: 'idle',
      reason: 'previous-task-failed-no-follow-up',
      lastTask: { id: task.id, result: 'FAIL' }
    })
    expect(f.runTask).not.toHaveBeenCalled()
    expect(readFileSync(item.path, 'utf8')).toBe(before)
  }
)

it('keeps incomplete crash claims blocked without clearing or replay', async () => {
  const f = fixture()
  const task = { id: 'interrupted-repair', sha: 'a'.repeat(40), workerSha }
  await expect(
    executeJournaledTask(f.home, task, workerSha, async () => {
      throw new Error('lost before terminal report')
    })
  ).rejects.toThrow('lost before terminal report')
  const claim = join(f.home, 'claims', `${task.id}.json`)
  const before = readFileSync(claim, 'utf8')
  writeFileSync(
    join(f.home, 'session.json'),
    JSON.stringify({ workerSha, state: 'running', task: task.id })
  )
  await pollWorker(f)
  expect(session(f)).toMatchObject({ state: 'blocked', reason: 'incomplete-claim' })
  expect(f.runTask).not.toHaveBeenCalled()
  expect(readFileSync(claim, 'utf8')).toBe(before)
})

it.each(['pause', 'stop'])('restores durable outcome while honoring Owner %s', async (action) => {
  const f = fixture()
  const task = { id: 'finished-before-control', sha: 'a'.repeat(40), workerSha }
  await executeJournaledTask(f.home, task, workerSha, async () => ({
    version: 2,
    task: JSON.stringify(task),
    id: task.id,
    sha: task.sha,
    workerSha,
    passed: false,
    published: true,
    steps: []
  }))
  writeFileSync(
    join(f.home, 'session.json'),
    JSON.stringify({
      workerSha,
      state: 'running',
      task: task.id,
      lastTask: { id: 'older-task', result: 'PASS' }
    })
  )
  writeFileSync(join(f.home, 'control.json'), JSON.stringify({ id: 7, action }))
  await pollWorker(f)
  expect(session(f)).toMatchObject({
    state: action === 'pause' ? 'paused' : 'stopped',
    lastTask: { id: task.id, result: 'FAIL' }
  })
  expect(f.runTask).not.toHaveBeenCalled()
})

it('does not restore another Worker revision from a stale running marker', async () => {
  const f = fixture()
  const other = 'c'.repeat(40)
  const task = { id: 'other-worker-repair', sha: 'a'.repeat(40), workerSha: other }
  await executeJournaledTask(f.home, task, other, async () => ({
    version: 2,
    task: JSON.stringify(task),
    id: task.id,
    sha: task.sha,
    workerSha: other,
    passed: false,
    published: true,
    steps: []
  }))
  writeFileSync(
    join(f.home, 'session.json'),
    JSON.stringify({
      workerSha,
      state: 'running',
      task: task.id,
      lastTask: { id: 'same-worker-task', result: 'PASS' }
    })
  )
  await pollWorker(f)
  expect(session(f)).toMatchObject({
    reason: 'no-ready-task',
    lastTask: { id: 'same-worker-task', result: 'PASS' }
  })
  expect(f.runTask).not.toHaveBeenCalled()
})
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

it('keeps a failed task visible across subsequent idle polls without replay', async () => {
  const f = fixture()
  const task = { id: 'source-repair', sha: 'a'.repeat(40) }
  f.selectTasks = (_comments, completed) => (completed.has(task.id) ? [] : [task])
  f.runTask.mockResolvedValue({
    version: 2,
    task: JSON.stringify(task),
    id: task.id,
    sha: task.sha,
    workerSha,
    passed: false,
    steps: [{ name: 'vitest', passed: false }]
  })
  await pollWorker(f)
  expect(session(f)).toMatchObject({
    state: 'task-failed',
    reason: 'task-failed',
    lastTask: { id: task.id, result: 'FAIL' }
  })
  await pollWorker(f)
  expect(session(f)).toMatchObject({
    state: 'idle',
    reason: 'previous-task-failed-no-follow-up',
    lastTask: { id: task.id, result: 'FAIL' }
  })
  expect(f.runTask).toHaveBeenCalledTimes(1)
})

it.each([
  ['pause', 'paused', 'owner-pause'],
  ['stop', 'stopped', 'owner-stop']
])('attributes owner %s without executing a task', async (action, state, reason) => {
  const f = fixture()
  writeFileSync(join(f.home, 'control.json'), JSON.stringify({ id: 7, action }))
  await pollWorker(f)
  expect(session(f)).toMatchObject({ state, reason })
  expect(f.runTask).not.toHaveBeenCalled()
})

it('distinguishes code-integrity blocking from an empty queue without leaking the error', async () => {
  const f = fixture()
  f.command = vi.fn(async (bin) => (bin === 'gh' ? '[[]]' : 'PRIVATE_VALUE'))
  await expect(pollWorker(f)).rejects.toThrow()
  expect(session(f)).toMatchObject({ state: 'blocked', reason: 'worker-integrity' })
  expect(JSON.stringify(session(f))).not.toContain('PRIVATE_VALUE')
})

it('does not carry unvalidated or other-SHA task history into health', async () => {
  const f = fixture()
  writeFileSync(
    join(f.home, 'session.json'),
    JSON.stringify({ workerSha: 'c'.repeat(40), lastTask: { id: 'private', result: 'FAIL' } })
  )
  await pollWorker(f)
  expect(session(f)).toMatchObject({ reason: 'no-ready-task' })
  expect(session(f)).not.toHaveProperty('lastTask')
})

it('publishes a reason transition immediately and suppresses unchanged health; rejects raw reasons', async () => {
  const f = fixture()
  const command = vi.fn(async () => '{"id":5}')
  const status = { workerSha, state: 'idle', reason: 'no-ready-task' }
  await updateHeartbeat(f.home, status, [], command, 1000)
  await updateHeartbeat(f.home, status, [], command, 1001)
  expect(command).toHaveBeenCalledTimes(1)
  await updateHeartbeat(
    f.home,
    {
      ...status,
      reason: 'previous-task-failed-no-follow-up',
      lastTask: { id: 'source-repair', result: 'FAIL' }
    },
    [],
    command,
    1002
  )
  expect(command).toHaveBeenCalledTimes(2)
  expect(command.mock.calls[1][3]).toContain('Last task: source-repair; result=FAIL')
  await updateHeartbeat(
    f.home,
    { ...status, reason: 'PRIVATE_VALUE', lastTask: { id: '../PRIVATE_VALUE', result: 'FAIL' } },
    [],
    command,
    1003
  )
  expect(command.mock.calls[2][3]).not.toContain('PRIVATE_VALUE')
})
