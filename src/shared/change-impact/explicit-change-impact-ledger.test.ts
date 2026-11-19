import { describe, expect, it } from 'vitest'
import type {
  ExplicitChangeImpactAdmission,
  ExplicitChangeImpactEnvelope,
  ExplicitChangeImpactFact
} from './explicit-change-impact'
import {
  appendExplicitChangeImpactLedger,
  createExplicitChangeImpactLedger,
  replayExplicitChangeImpactLedger
} from './explicit-change-impact-ledger'

const admission: ExplicitChangeImpactAdmission = {
  projectId: 'project-a',
  sourceId: 'main-impact-source',
  producerRevision: 7,
  authorizationRevision: 11,
  allowedTaskIds: ['task-a', 'task-b'],
  allowedOwnerIds: ['owner-b'],
  allowedKinds: ['public_api_change', 'schema_change'],
  allowedScopeRefs: ['api:users/v2']
}

const fact = (overrides: Partial<ExplicitChangeImpactFact> = {}): ExplicitChangeImpactFact => ({
  factId: 'fact-api',
  revision: 1,
  kind: 'public_api_change',
  sourceTaskId: 'task-a',
  impactedTaskIds: ['task-b'],
  ownerIds: ['owner-b'],
  scopeRefs: ['api:users/v2'],
  evidenceRefs: ['event-1'],
  explanation: 'The public user contract changed.',
  status: 'active',
  ...overrides
})

const envelope = (
  observedAt: string,
  facts: ExplicitChangeImpactFact[] = [fact()]
): ExplicitChangeImpactEnvelope => ({
  version: 1,
  projectId: admission.projectId,
  sourceId: admission.sourceId,
  producerRevision: admission.producerRevision,
  authorizationRevision: admission.authorizationRevision,
  observedAt,
  facts
})

describe('explicit Change Impact fact ledger', () => {
  it('replays monotonic replacements across separately observed envelopes', () => {
    const initial = createExplicitChangeImpactLedger(admission)
    const first = appendExplicitChangeImpactLedger(
      initial,
      envelope('2026-11-19T00:00:00Z'),
      admission
    )
    if (!first.ok) {
      throw new Error(first.error)
    }
    const second = appendExplicitChangeImpactLedger(
      first.value.ledger,
      envelope('2026-11-19T00:01:00Z', [
        fact({ revision: 2, evidenceRefs: ['event-2'], explanation: 'Reviewed update.' })
      ]),
      admission
    )
    expect(second.ok && second.value.warnings[0]).toEqual(
      expect.objectContaining({
        warningId: 'impact:v1:project-a:fact-api:2',
        evidenceRefs: ['event-2'],
        explanation: 'Reviewed update.'
      })
    )
  })

  it('accepts a later retraction and restores it from a JSON snapshot', () => {
    const first = appendExplicitChangeImpactLedger(
      createExplicitChangeImpactLedger(admission),
      envelope('2026-11-19T00:00:00Z'),
      admission
    )
    if (!first.ok) {
      throw new Error(first.error)
    }
    const retracted = appendExplicitChangeImpactLedger(
      first.value.ledger,
      envelope('2026-11-19T00:01:00Z', [fact({ revision: 2, status: 'retracted' })]),
      admission
    )
    expect(retracted.ok && retracted.value.warnings).toEqual([])
    if (retracted.ok) {
      expect(
        replayExplicitChangeImpactLedger(
          JSON.parse(JSON.stringify(retracted.value.ledger)),
          admission
        )
      ).toEqual({ ok: true, value: [] })
    }
  })

  it('rejects stale observations, fact replay and identity mutation across batches', () => {
    const first = appendExplicitChangeImpactLedger(
      createExplicitChangeImpactLedger(admission),
      envelope('2026-11-19T00:01:00Z'),
      admission
    )
    if (!first.ok) {
      throw new Error(first.error)
    }
    expect(
      appendExplicitChangeImpactLedger(
        first.value.ledger,
        envelope('2026-11-19T00:00:00Z', [fact({ revision: 2 })]),
        admission
      )
    ).toEqual({ ok: false, error: 'Impact ledger observation is stale or replayed' })
    expect(
      appendExplicitChangeImpactLedger(
        first.value.ledger,
        envelope('2026-11-19T00:02:00Z'),
        admission
      )
    ).toEqual({ ok: false, error: 'Impact fact revision is not monotonic' })
    const changed = appendExplicitChangeImpactLedger(
      first.value.ledger,
      envelope('2026-11-19T00:02:00Z', [fact({ revision: 2, kind: 'schema_change' })]),
      admission
    )
    expect(changed).toEqual({ ok: false, error: 'Impact fact identity changed across revisions' })
  })

  it('rejects a foreign historical envelope even when the latest envelope matches', () => {
    const ledger = createExplicitChangeImpactLedger(admission)
    expect(
      replayExplicitChangeImpactLedger(
        {
          ...ledger,
          envelopes: [
            { ...envelope('2026-11-19T00:00:00Z'), sourceId: 'foreign' },
            envelope('2026-11-19T00:01:00Z', [fact({ revision: 2 })])
          ]
        },
        admission
      )
    ).toEqual({ ok: false, error: 'Impact source binding changed' })
  })

  it('fails closed on ledger or envelope binding changes and unknown state', () => {
    const ledger = createExplicitChangeImpactLedger(admission)
    expect(replayExplicitChangeImpactLedger({ ...ledger, projectId: 'other' }, admission)).toEqual({
      ok: false,
      error: 'Impact ledger binding changed'
    })
    expect(replayExplicitChangeImpactLedger({ ...ledger, grant: 'admin' }, admission).ok).toBe(
      false
    )
    expect(
      appendExplicitChangeImpactLedger(
        ledger,
        { ...envelope('2026-11-19T00:00:00Z'), sourceId: 'other' },
        admission
      )
    ).toEqual({ ok: false, error: 'Impact source binding changed' })
  })
})
