import { afterEach, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeStructuredLedger } from './session-native-structured-ledger'

const databases: OrchestrationDb[] = []
afterEach(() => {
  for (const db of databases.splice(0)) {
    db.close()
  }
})
function fixture() {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const results = new SessionNativeAttemptResults(db)
  let live = true
  const ledger = createSessionNativeStructuredLedger(db, { current: () => live, prompt: 'OK' })
  const attempt = ledger.dispatch('request', 1)
  const snapshot = {
    ...attempt,
    projectId: 'p',
    workspaceId: 'w',
    authorizationEpoch: 'e',
    authorizationSessionId: 's',
    grantId: 'g',
    provider: 'codex' as const,
    providerSessionId: 'thread',
    providerThreadId: 'thread',
    providerTurnId: 'turn',
    event: 'turn/completed' as const,
    source: 'main-owned-provider' as const,
    terminalState: 'succeeded' as const,
    result: 'OK',
    resultSha256: createHash('sha256').update('OK').digest('hex'),
    observedAt: 1,
    receivedAt: 2
  }
  return {
    db,
    results,
    ledger,
    snapshot,
    revoke: () => {
      live = false
    }
  }
}
it('owns a distinct non-Worker structured authority and atomically settles the exact attempt', () => {
  const f = fixture()
  expect(f.snapshot.agentInstanceId).toMatch(/^qa-structured:/)
  expect(f.ledger.finalize(f.results, f.snapshot)).toBe(true)
  expect(f.db.getTask(f.snapshot.taskId)?.status).toBe('completed')
  expect(f.db.getDispatchContextById(f.snapshot.attemptId)?.status).toBe('completed')
  expect(f.results.read(f.snapshot)).toMatchObject({ availability: 'PROVEN', snapshot: f.snapshot })
  expect(f.ledger.current()).toBe(true)
})
it('rejects a changed request or transport generation without a snapshot or terminal write', () => {
  for (const altered of [{ requestId: 'foreign' }, { generation: 2 }]) {
    const f = fixture()
    expect(f.ledger.finalize(f.results, { ...f.snapshot, ...altered })).toBe(false)
    expect(f.results.read(f.snapshot).availability).toBe('NOT_PROVEN')
    expect(f.db.getTask(f.snapshot.taskId)?.status).toBe('dispatched')
  }
})
it('rejects revoked authorization and competing ledger changes before finalization', () => {
  const f = fixture()
  f.revoke()
  expect(f.ledger.finalize(f.results, f.snapshot)).toBe(false)
  expect(f.results.read(f.snapshot).availability).toBe('NOT_PROVEN')
  const other = fixture()
  other.db.updateTaskStatus(other.snapshot.taskId, 'failed', 'external')
  expect(other.ledger.finalize(other.results, other.snapshot)).toBe(false)
})
it('retains the immutable snapshot after retirement and refuses a second dispatch', () => {
  const f = fixture()
  f.ledger.finalize(f.results, f.snapshot)
  f.ledger.retire('cancelled')
  expect(f.results.read(f.snapshot).availability).toBe('PROVEN')
  expect(() => f.ledger.dispatch('request2', 2)).toThrow()
})

it('rolls back the immutable snapshot when terminal lifecycle settlement fails', () => {
  const f = fixture()
  const update = vi.spyOn(f.db, 'updateTaskStatus').mockImplementation(() => {
    throw new Error('disk failure')
  })
  expect(() => f.ledger.finalize(f.results, f.snapshot)).toThrow('disk failure')
  update.mockRestore()
  expect(f.results.read(f.snapshot).availability).toBe('NOT_PROVEN')
  expect(f.db.getTask(f.snapshot.taskId)?.status).toBe('dispatched')
})
