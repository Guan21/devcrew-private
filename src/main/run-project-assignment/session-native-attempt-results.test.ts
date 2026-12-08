import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { createRootDispatch } from '../runtime/orchestration/db/root-dispatch-test-fixture'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeAttemptCompletion } from './session-native-attempt-completion'
import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'
import type {
  SessionNativeCompletionEvent,
  SessionNativeCompletionSource
} from './session-native-attempt-completion'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})

function fixture() {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const task = db.createTask({ runId: 'run_legacy_local', spec: 'completion fixture' })
  const dispatch = createRootDispatch(db, task.id, 'worker')
  const identity: SessionNativeAttemptIdentity = {
    projectId: 'project',
    workspaceId: 'workspace',
    runId: dispatch.run_id,
    taskId: task.id,
    attemptId: dispatch.id,
    authorizationEpoch: 'epoch',
    authorizationSessionId: 'session',
    grantId: 'grant',
    agentInstanceId: 'worker:incarnation',
    generation: 4,
    requestId: 'main-request'
  }
  const turn = {
    provider: 'codex' as const,
    providerSessionId: 'provider-session',
    providerThreadId: 'thread',
    providerTurnId: 'turn'
  }
  let listener: (event: SessionNativeCompletionEvent) => void = () => {}
  let current = true
  const unsubscribe = vi.fn()
  const source: SessionNativeCompletionSource = {
    bind: vi.fn(() => ({
      ...turn,
      startedAt: 10,
      subscribe: (receive) => {
        listener = receive
        return unsubscribe
      }
    }))
  }
  const store = new SessionNativeAttemptResults(db)
  const changed = vi.fn()
  const completion = createSessionNativeAttemptCompletion({ store, source, now: () => 30, changed })
  const stop = completion.track(identity, () => current)
  const event: SessionNativeCompletionEvent = {
    ...identity,
    ...turn,
    event: 'turn/completed',
    source: 'main-owned-provider',
    terminalState: 'succeeded',
    observedAt: 20,
    result: 'ACCEPTANCE-MARKER'
  }
  const read = (attemptId = dispatch.id) =>
    store.read({ projectId: 'project', workspaceId: 'workspace', attemptId })
  return {
    db,
    task,
    dispatch,
    identity,
    turn,
    source,
    store,
    completion,
    event,
    changed,
    unsubscribe,
    stop,
    read,
    emit: (value = event) => listener(value),
    revoke: () => {
      current = false
    }
  }
}

it('persists one exact-attempt immutable terminal snapshot and treats identical completion as idempotent', () => {
  const f = fixture()
  f.emit()
  f.emit()
  const first = f.read()
  expect(first).toMatchObject({
    availability: 'PROVEN',
    snapshot: {
      ...f.identity,
      ...f.turn,
      result: 'ACCEPTANCE-MARKER',
      terminalState: 'succeeded',
      receivedAt: 30
    }
  })
  expect(f.db.db.prepare('SELECT count(*) AS n FROM session_native_attempt_results').get()?.n).toBe(
    1
  )
  f.emit({ ...f.event, terminalState: 'failed', result: 'replacement' })
  expect(f.read()).toEqual(first)
  expect(() => f.db.db.exec("UPDATE session_native_attempt_results SET payload = '{}' ")).toThrow()
  if (first.availability === 'PROVEN') {
    const reordered = Object.fromEntries(
      Object.entries(first.snapshot).toReversed()
    ) as typeof first.snapshot
    expect(() => f.store.write({ ...reordered, receivedAt: 40 }, () => true)).not.toThrow()
    expect(f.read()).toEqual(first)
  }
})

it('lists verified saved attempts only within their exact Project and workspace', () => {
  const f = fixture()
  f.emit()
  expect(f.store.list({ projectId: 'project', workspaceId: 'workspace' })).toEqual([
    {
      attemptId: f.identity.attemptId,
      runId: f.identity.runId,
      taskId: f.identity.taskId,
      terminalState: 'succeeded',
      receivedAt: 30
    }
  ])
  expect(f.store.list({ projectId: 'other', workspaceId: 'workspace' })).toEqual([])
  expect(f.store.list({ projectId: 'project', workspaceId: 'other' })).toEqual([])
})

it('persists failed completion and removes snapshots only with their deleted attempt', () => {
  const f = fixture()
  f.emit({ ...f.event, terminalState: 'failed', result: 'fixture-failure' })
  expect(f.read()).toMatchObject({
    availability: 'PROVEN',
    snapshot: { terminalState: 'failed', result: 'fixture-failure' }
  })
  f.db.resetTasks()
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(f.db.db.prepare('SELECT count(*) AS n FROM session_native_attempt_results').get()?.n).toBe(
    0
  )
})

it('rechecks live authorization inside the SQLite transaction', () => {
  const f = fixture()
  f.stop()
  let checks = 0
  f.completion.track(f.identity, () => ++checks < 3)
  f.emit()
  expect(checks).toBeGreaterThanOrEqual(3)
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
})

it('preserves revocation writes performed by an authorization check that rejects completion', () => {
  const f = fixture()
  f.stop()
  f.db.db.exec('CREATE TABLE revocation_receipts (reason TEXT)')
  let checks = 0
  f.completion.track(f.identity, () => {
    if (++checks < 3) {
      return true
    }
    f.db.db.prepare('INSERT INTO revocation_receipts VALUES (?)').run('revoked')
    return false
  })
  f.emit()
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(f.db.db.prepare('SELECT count(*) AS n FROM revocation_receipts').get()?.n).toBe(1)
})

it.each([
  'projectId',
  'workspaceId',
  'runId',
  'taskId',
  'attemptId',
  'authorizationEpoch',
  'authorizationSessionId',
  'grantId',
  'agentInstanceId',
  'requestId',
  'providerSessionId',
  'providerThreadId',
  'providerTurnId'
] as const)('rejects a completion with wrong %s', (field) => {
  const f = fixture()
  f.emit({ ...f.event, [field]: 'foreign' })
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(f.changed).not.toHaveBeenCalled()
})

it.each([
  { generation: 5 },
  { provider: 'other' },
  { event: 'turn/started' },
  { source: 'renderer' },
  { observedAt: 9 },
  { observedAt: Number.NaN },
  { result: 'x'.repeat(16_385) }
])('rejects wrong generation, provenance, event order or invalid payload %j', (changes) => {
  const f = fixture()
  f.emit({ ...f.event, ...changes } as SessionNativeCompletionEvent)
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
})

it('keeps prior result readable after retry and refuses a late event for the old attempt', () => {
  const f = fixture()
  f.emit()
  const saved = f.read()
  f.db.failDispatch(f.dispatch.id, 'fixture retry')
  const next = createRootDispatch(f.db, f.task.id, 'worker-next')
  f.emit({ ...f.event, result: 'LATE-REPLACEMENT' })
  expect(f.read()).toEqual(saved)
  expect(f.read(next.id)).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(
    f.store.read({ projectId: 'foreign', workspaceId: 'workspace', attemptId: f.dispatch.id })
  ).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(
    f.store.read({ projectId: 'project', workspaceId: 'foreign', attemptId: f.dispatch.id })
  ).toMatchObject({ availability: 'NOT_PROVEN' })
})

it.each(['revoke', 'cancel', 'stop', 'replace'] as const)(
  'rejects late completion after %s without altering history',
  (kind) => {
    const f = fixture()
    if (kind === 'revoke') {
      f.revoke()
    }
    if (kind === 'cancel') {
      f.db.failDispatch(f.dispatch.id, 'cancelled')
    }
    if (kind === 'stop') {
      f.stop()
    }
    if (kind === 'replace') {
      f.db.failDispatch(f.dispatch.id, 'retry')
      createRootDispatch(f.db, f.task.id, 'next')
    }
    f.emit()
    expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
  }
)

it('keeps PTY without provider request-to-turn association NOT_PROVEN', () => {
  const f = fixture()
  f.stop()
  const unsupported = createSessionNativeAttemptCompletion({
    store: f.store,
    now: () => 30,
    changed: f.changed
  })
  unsupported.track(f.identity, () => true)
  expect(f.read()).toEqual({
    availability: 'NOT_PROVEN',
    reason: 'PROVIDER_TURN_BINDING_UNAVAILABLE'
  })
})

it('does not publish a completed UI result if SQLite storage fails', () => {
  const f = fixture()
  f.db.db.exec(
    "CREATE TRIGGER deny_native_result BEFORE INSERT ON session_native_attempt_results BEGIN SELECT RAISE(ABORT, 'fixture disk failure'); END"
  )
  expect(() => f.emit()).not.toThrow()
  expect(f.read()).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(f.changed).not.toHaveBeenCalled()
})

it('uses the Main terminal transaction writer when explicitly installed', () => {
  const f = fixture()
  const finalize = vi.fn(() => false)
  const completion = createSessionNativeAttemptCompletion({
    store: f.store,
    source: f.source,
    finalize,
    changed: f.changed
  })
  completion.track(f.identity, () => true)
  f.emit()
  expect(finalize).toHaveBeenCalledOnce()
  expect(f.read().availability).toBe('NOT_PROVEN')
})
