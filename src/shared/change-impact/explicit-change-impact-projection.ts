import type {
  ExplicitChangeImpactDecision,
  ExplicitChangeImpactKind,
  ExplicitChangeImpactWarning
} from './explicit-change-impact'

export type ExplicitChangeImpactEvent = {
  eventId: string
  eventType: 'DEPENDENCY_IMPACT'
  projectId: string
  sourceId: string
  producerRevision: number
  authorizationRevision: number
  observedAt: string
  warningId: string
  kind: ExplicitChangeImpactKind
  sourceTaskId: string
  impactedTaskIds: string[]
  ownerIds: string[]
  scopeRefs: string[]
  evidenceRefs: string[]
  explanation: string
  blocksWork: false
}

export type ExplicitChangeImpactAttentionItem = {
  attentionId: string
  category: 'DEPENDENCY_IMPACT'
  projectId: string
  warningId: string
  ownerIds: string[]
  taskIds: string[]
  reason: string
  evidenceRefs: string[]
  status: ExplicitChangeImpactWarning['status']
  audit: ExplicitChangeImpactDecision[]
  blocksWork: false
}

export function projectExplicitChangeImpactWarning(warning: ExplicitChangeImpactWarning): {
  event: ExplicitChangeImpactEvent
  attention: ExplicitChangeImpactAttentionItem
} {
  return {
    event: {
      eventId: ['development-event', 'dependency-impact', warning.warningId]
        .map(encodeURIComponent)
        .join(':'),
      eventType: 'DEPENDENCY_IMPACT',
      projectId: warning.projectId,
      sourceId: warning.sourceId,
      producerRevision: warning.producerRevision,
      authorizationRevision: warning.authorizationRevision,
      observedAt: warning.observedAt,
      warningId: warning.warningId,
      kind: warning.kind,
      sourceTaskId: warning.sourceTaskId,
      impactedTaskIds: [...warning.impactedTaskIds],
      ownerIds: [...warning.ownerIds],
      scopeRefs: [...warning.scopeRefs],
      evidenceRefs: [...warning.evidenceRefs],
      explanation: warning.explanation,
      blocksWork: false
    },
    attention: {
      attentionId: ['attention', 'dependency-impact', warning.warningId]
        .map(encodeURIComponent)
        .join(':'),
      category: 'DEPENDENCY_IMPACT',
      projectId: warning.projectId,
      warningId: warning.warningId,
      ownerIds: [...warning.ownerIds],
      taskIds: [warning.sourceTaskId, ...warning.impactedTaskIds].sort(),
      reason: warning.explanation,
      evidenceRefs: [...warning.evidenceRefs],
      status: warning.status,
      audit: structuredClone(warning.audit),
      blocksWork: false
    }
  }
}
