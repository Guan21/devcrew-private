import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  watchAdmission,
  recordUiStage,
  cancellationState,
  uiOutcome,
  uiSucceeded,
  outageOutcome
} from './installed-scenarios.mjs'

const scope = {
  projectId: 'project',
  workspaceId: 'workspace',
  grantId: 'grant',
  authorizationEpoch: 'epoch',
  authorizationSessionId: 'session',
  expiresAt: 1000
}
const identity = {
  ...scope,
  attemptId: 'attempt',
  taskId: 'task',
  runId: 'run',
  requestId: 'request',
  agentInstanceId: 'agent',
  generation: 1
}
const child = { pid: 11, creationTimeMs: 42, imagePath: 'codex.exe' }
const providerTurn = {
  providerThreadId: 'thread',
  providerSessionId: 'session',
  providerTurnId: 'turn'
}
const prepared = {
  version: 3,
  transport: 'app-server',
  operationHash: '1'.repeat(64),
  state: 'PREPARED',
  scope,
  observedMonotonicAt: 1
}
const submitted = { ...prepared, state: 'SUBMITTING', identity, observedMonotonicAt: 2 }
const observing = {
  ...submitted,
  state: 'OBSERVING',
  child,
  providerTurn,
  cleanup: 'not-started',
  observedMonotonicAt: 3
}
const revoked = {
  ...observing,
  state: 'REVOKED',
  reason: 'REVOKED',
  cleanup: 'pending',
  observedMonotonicAt: 4
}
const exited = { ...revoked, cleanup: 'exited', observedMonotonicAt: 5 }
const active = [prepared, submitted, observing]

test('stage, scenario and runner agree when cancellation was not observed', async () => {
  const entry = {}
  const scenarios = {}
  await recordUiStage(entry, scenarios, 'runningCancellation', async () => cancellationState([]))
  assert.equal(entry.status, 'NOT_RUN')
  assert.equal(scenarios.runningCancellation.status, entry.status)
  assert.equal(uiOutcome(scenarios, { exerciseRunningCancellation: true }), 'BLOCKED')
  await assert.rejects(
    recordUiStage(entry, scenarios, 'runningCancellation', async () => {
      throw new Error('UI assertion failed')
    })
  )
  assert.equal(entry.status, 'FAIL')
  assert.equal(scenarios.runningCancellation.status, entry.status)
})

test('a fresh Main observation precedes the click and exact owned exit', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'devcrew-cancel-'))
  const put = (index, row) => writeFile(join(dir, `${index}.json`), JSON.stringify(row))
  await put('old', { ...prepared, operationHash: '2'.repeat(64) })
  const watch = await watchAdmission(dir)
  await Promise.all(active.map((row, index) => put(index, row)))
  const observation = await watch.beforeRevoke()
  assert.equal(observation.state, 'OBSERVING')
  await put(5, exited)
  await put(4, revoked)
  const result = await watch.afterRevoke(observation)
  assert.equal(result.status, 'PASS')
  assert.equal(result.operationHash, prepared.operationHash)
  assert.equal(result.descendantExitClaimed, false)
})
test('no success from a missed observation, an early completion or a different operation', () => {
  assert.equal(cancellationState([]).status, 'NOT_RUN')
  assert.equal(cancellationState([...active, exited]).status, 'NOT_RUN')
  assert.equal(
    cancellationState([...active, { ...exited, state: 'PROVEN' }], observing).status,
    'NOT_RUN'
  )
  assert.equal(cancellationState([...active, revoked], observing).status, 'BLOCKED')
  for (const change of [
    { operationHash: '2'.repeat(64) },
    { reason: 'AUTHORIZATION_CHANGED' },
    { state: 'QUARANTINED' },
    { observedMonotonicAt: 2 },
    { identity: { ...identity, attemptId: 'foreign' } },
    { providerTurn: { ...providerTurn, providerTurnId: 'foreign' } },
    { child: { ...child, creationTimeMs: 43 } },
    { scope: { ...scope, grantId: 'other' } },
    { cleanup: 'unverifiable' }
  ]) {
    assert.equal(
      cancellationState([...active, revoked, { ...exited, ...change }], observing).status,
      'BLOCKED'
    )
  }
})
test('incomplete or ambiguous evidence cannot start a positive observation', () => {
  for (const rows of [
    [observing],
    [...active, prepared],
    [prepared, submitted, { ...observing, child: undefined }],
    [prepared, submitted, { ...observing, providerTurn: {} }],
    [prepared, submitted, { ...observing, identity: {} }]
  ]) {
    assert.notEqual(cancellationState(rows).state, 'OBSERVING')
  }
})
test('missing coverage stays visible and a requested blocked check fails the gate', () => {
  const pass = { status: 'PASS' },
    skipped = { status: 'NOT_RUN' }
  const checks = {
    runningCancellation: pass,
    providerFailureCleanup: pass,
    lateResultIsolation: skipped
  }
  assert.equal(uiOutcome(checks), 'PASS_WITH_GAPS')
  assert.equal(uiOutcome({ ...checks, runningCancellation: skipped }), 'PASS_WITH_GAPS')
  assert.equal(
    uiOutcome({ ...checks, runningCancellation: skipped }, { exerciseRunningCancellation: true }),
    'BLOCKED'
  )
  assert.equal(
    uiOutcome({ ...checks, providerFailureCleanup: skipped }, { stopProvider: true }),
    'BLOCKED'
  )
  assert.equal(uiSucceeded('BLOCKED'), false)
  assert.equal(uiSucceeded('PASS_WITH_GAPS'), true)
  assert.equal(uiOutcome({ ...checks, providerFailureCleanup: { status: 'BLOCKED' } }), 'BLOCKED')
  assert.equal(uiOutcome({ ...checks, runningCancellation: { status: 'FAIL' } }), 'FAIL')
})
test('outage waits for the exact child to exit and rejects quarantine', async () => {
  const state = 'FAILED — STRUCTURED_PROVIDER_RECOVERY_TIMEOUT'
  const pending = { ...revoked, state: 'FAILED', reason: 'STRUCTURED_PROVIDER_RECOVERY_TIMEOUT' }
  const done = { ...pending, cleanup: 'exited', observedMonotonicAt: 5 }
  const rows = [...active, pending]
  assert.equal(outageOutcome(state).status, 'BLOCKED')
  assert.equal(outageOutcome(state, rows).status, 'BLOCKED')
  assert.equal(outageOutcome(state, [...rows, { ...done, state: 'QUARANTINED' }]).status, 'BLOCKED')
  assert.equal(
    outageOutcome(state, [...rows, { ...done, child: { ...child, pid: 12 } }]).status,
    'BLOCKED'
  )
  const dir = await mkdtemp(join(tmpdir(), 'devcrew-outage-'))
  const watch = await watchAdmission(dir)
  await Promise.all(rows.map((row, i) => writeFile(join(dir, `${i}.json`), JSON.stringify(row))))
  const result = watch.afterOutage(state)
  await writeFile(join(dir, 'exit.json'), JSON.stringify(done))
  assert.equal((await result).status, 'PASS')
})
test('outage cannot pass on unrelated revocation, expiry or text in the prompt', () => {
  for (const state of [
    'EXPIRED',
    'REVOKED',
    'PROVEN',
    'QUARANTINED',
    'PREPARED\nFAILED',
    'FAILED — AUTHORIZATION_CHANGED',
    ''
  ]) {
    assert.equal(outageOutcome(state).status, 'BLOCKED')
  }
})
