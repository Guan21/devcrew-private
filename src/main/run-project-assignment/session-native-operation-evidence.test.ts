import { expect, it } from 'vitest'
import { sessionNativeOperationEvidence } from './session-native-operation-evidence'
import type { SessionNativeOperation } from './session-native-operation-contracts'
import { SessionNativeOperationCommitError } from './session-native-operation-domain'

it('retains separate failure fingerprints while excluding prompt, tokens and raw messages', () => {
  const op = {
    reference: 'private-reference',
    sequence: 1,
    state: 'QUARANTINED',
    reason: 'COMMIT_OUTCOME_UNKNOWN',
    effects: ['DB_OUTCOME_UNKNOWN'],
    failures: [
      new AggregateError(
        [new Error('secret-capability'), new Error('secret-login')],
        'injected pair'
      ),
      new SessionNativeOperationCommitError(new Error('secret-first'), new Error('secret-cleanup'))
    ],
    ledger: { run: { id: 'r' }, task: { id: 't' } }
  } as unknown as SessionNativeOperation
  const evidence = sessionNativeOperationEvidence(op)
  const serialized = JSON.stringify(evidence)
  expect(evidence.errors[0].errors).toHaveLength(2)
  expect(evidence.errors[1].errors).toHaveLength(2)
  expect(serialized).not.toContain('secret-')
  expect(serialized).not.toContain('private-reference')
  expect(evidence).toMatchObject({ state: 'QUARANTINED', runId: 'r', taskId: 't' })
})
