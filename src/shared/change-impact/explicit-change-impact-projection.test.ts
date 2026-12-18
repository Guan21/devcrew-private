import { describe, expect, it } from 'vitest'
import type { ExplicitChangeImpactWarning } from './explicit-change-impact'
import { projectExplicitChangeImpactWarning } from './explicit-change-impact-projection'

const warning = (): ExplicitChangeImpactWarning => ({
  warningId: 'impact:v1:project-a:fact-api:1',
  projectId: 'project-a',
  sourceId: 'main-impact-source',
  producerRevision: 7,
  authorizationRevision: 11,
  observedAt: '2026-11-19T00:00:00Z',
  kind: 'public_api_change',
  sourceTaskId: 'task-a',
  impactedTaskIds: ['task-b', 'task-c'],
  ownerIds: ['owner-b'],
  scopeRefs: ['api:users/v2'],
  evidenceRefs: ['event-1', 'event-2'],
  explanation: 'The public user contract changed.',
  status: 'open',
  audit: [],
  blocksWork: false
})

describe('explicit Change Impact projection', () => {
  it('projects an evidence-bound DEPENDENCY_IMPACT event and owner attention item', () => {
    const projection = projectExplicitChangeImpactWarning(warning())
    expect(projection.event).toEqual(
      expect.objectContaining({
        eventType: 'DEPENDENCY_IMPACT',
        projectId: 'project-a',
        sourceId: 'main-impact-source',
        producerRevision: 7,
        authorizationRevision: 11,
        observedAt: '2026-11-19T00:00:00Z',
        ownerIds: ['owner-b'],
        evidenceRefs: ['event-1', 'event-2'],
        blocksWork: false
      })
    )
    expect(projection.attention).toEqual(
      expect.objectContaining({
        category: 'DEPENDENCY_IMPACT',
        ownerIds: ['owner-b'],
        taskIds: ['task-a', 'task-b', 'task-c'],
        status: 'open',
        blocksWork: false
      })
    )
  })

  it('carries audited human decisions without sharing mutable arrays', () => {
    const value = warning()
    value.status = 'acknowledged'
    value.audit.push({
      decisionId: 'decision-1',
      warningId: value.warningId,
      revision: 1,
      action: 'acknowledged',
      actorId: 'owner-b',
      authorizationRevision: 11,
      decidedAt: '2026-11-19T00:01:00Z',
      evidenceRefs: ['review-1']
    })
    const projection = projectExplicitChangeImpactWarning(value)
    expect(projection.attention.status).toBe('acknowledged')
    expect(projection.attention.audit).toHaveLength(1)
    projection.attention.audit[0]!.actorId = 'changed'
    expect(value.audit[0]!.actorId).toBe('owner-b')
    expect(projection.attention.blocksWork).toBe(false)
  })
})
