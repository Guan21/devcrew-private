import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawnSync } from 'node:child_process'
import { observeGracefulQuit, withinDeadline } from './bounded-operations.mjs'

test('saved report finalization exits its driver despite lingering automation handles', () => {
  const moduleUrl = new URL('./bounded-operations.mjs', import.meta.url).href
  for (const exitCode of [0, 7]) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { finishAcceptanceDriver } from ${JSON.stringify(moduleUrl)};
      setInterval(() => {}, 10000);
      finishAcceptanceDriver({ status: 'RECORDED', descendantExitClaimed: false }, ${exitCode});
    `], { encoding: 'utf8', timeout: 2000, windowsHide: true })
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(result.status, exitCode)
    assert.deepEqual(JSON.parse(result.stdout), { status: 'RECORDED', descendantExitClaimed: false })
  }
})

test('a permanently pending evidence operation has a bounded wait', async () => {
  await assert.rejects(withinDeadline(() => new Promise(() => {}), 5, 'HTML evidence'), /HTML evidence exceeded/)
})

test('pending quit acknowledgement cannot prevent the full 45 second observation', async () => {
  let time = 0
  let reads = 0
  const observation = {}
  const exit = await observeGracefulQuit({
    requestQuit: () => new Promise(() => {}), readExit: () => { reads++; return { exited: false } },
    probeRenderer: async () => {}, observation,
    clock: () => time, pause: async (milliseconds) => { time += milliseconds }
  })
  assert.equal(exit.exited, false)
  assert.equal(observation.quitRequest, 'PENDING')
  assert.equal(observation.gracefulElapsedMs, 45000)
  assert(reads > 1)
})

test('an observed exact Main exit completes without waiting for unresolved quit request', async () => {
  let time = 0
  const observation = {}
  const exit = await observeGracefulQuit({ requestQuit: () => new Promise(() => {}),
    readExit: () => ({ exited: time >= 400, pid: 42 }), probeRenderer: async () => {}, observation,
    clock: () => time, pause: async (milliseconds) => { time += milliseconds }
  })
  assert.deepEqual(exit, { exited: true, pid: 42 })
  assert.equal(observation.gracefulElapsedMs, 400)
})
