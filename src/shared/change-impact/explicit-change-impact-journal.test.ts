import { describe, expect, it } from 'vitest'
import type { ExplicitChangeImpactWarning } from './explicit-change-impact'
import {
  appendExplicitChangeImpactDecisionJournal,
  createExplicitChangeImpactDecisionJournal,
  replayExplicitChangeImpactDecisionJournal
} from './explicit-change-impact-journal'

const warning = (): ExplicitChangeImpactWarning => ({
  warningId: 'impact:v1:project-a:fact-api:1',
  projectId: 'project-a',
  sourceId: 'main-impact-source',
  producerRevision: 7,
  authorizationRevision: 11,
  observedAt: '2026-11-19T00:00:00Z',
  kind: 'public_api_change',
  sourceTaskId: 'task-a',
  impactedTaskIds: ['task-b'],
  ownerIds: ['owner-b'],
  scopeRefs: ['api:users/v2'],
  evidenceRefs: ['event-1'],
  explanation: 'The public user contract changed.',
  status: 'open',
  audit: [],
  blocksWork: false
})

const decision = (revision: number, action: 'acknowledged' | 'dismissed' | 'reopened') => ({
  decisionId: `decision-${revision}`,
  warningId: warning().warningId,
  revision,
  action,
  actorId: 'owner-b',
  authorizationRevision: 11,
  decidedAt: `2026-11-19T00:0${revision}:00Z`,
  evidenceRefs: [`review-${revision}`]
})

describe('explicit Change Impact decision journal', () => {
  it('round-trips an auditable decision sequence through JSON', () => {
    const source = warning()
    const first = appendExplicitChangeImpactDecisionJournal(
      createExplicitChangeImpactDecisionJournal(source),
      source,
      [decision(1, 'acknowledged'), decision(2, 'dismissed')],
      ['owner-b']
    )
    expect(first.ok && first.value.warning.status).toBe('dismissed')
    if (!first.ok) {
      return
    }
    const restored = replayExplicitChangeImpactDecisionJournal(
      JSON.parse(JSON.stringify(first.value.journal)),
      source,
      ['owner-b']
    )
    expect(restored.ok && restored.value.status).toBe('dismissed')
    expect(restored.ok && restored.value.audit).toHaveLength(2)
  })

  it('appends from the persisted revision without losing earlier evidence', () => {
    const source = warning()
    const first = appendExplicitChangeImpactDecisionJournal(
      createExplicitChangeImpactDecisionJournal(source),
      source,
      [decision(1, 'acknowledged')],
      ['owner-b']
    )
    if (!first.ok) {
      throw new Error(first.error)
    }
    const second = appendExplicitChangeImpactDecisionJournal(
      first.value.journal,
      source,
      [decision(2, 'reopened')],
      ['owner-b']
    )
    expect(second.ok && second.value.warning.status).toBe('open')
    expect(second.ok && second.value.journal.decisions.map((entry) => entry.evidenceRefs)).toEqual([
      ['review-1'],
      ['review-2']
    ])
  })

  it('fails closed on binding changes, unknown fields and replay', () => {
    const source = warning()
    const journal = createExplicitChangeImpactDecisionJournal(source)
    for (const invalid of [
      { ...journal, projectId: 'project-b' },
      { ...journal, warningId: 'other-warning' },
      { ...journal, authorizationRevision: 12 },
      { ...journal, extraAuthority: true }
    ]) {
      expect(replayExplicitChangeImpactDecisionJournal(invalid, source, ['owner-b']).ok).toBe(false)
    }
    const replay = appendExplicitChangeImpactDecisionJournal(
      journal,
      source,
      [decision(1, 'acknowledged'), decision(1, 'dismissed')],
      ['owner-b']
    )
    expect(replay).toEqual({ ok: false, error: 'Impact decision replay or stale revision' })
  })
})
