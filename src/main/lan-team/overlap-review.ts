import { randomUUID } from 'node:crypto'
import type { OfflineTeamProjectClient } from '../offline-team-project-journal'
import type { TeamProjectScope } from '../offline-team-project-membership'
import type { TeamDevelopmentEvent } from '../../shared/team-development-event'
import { lanChangeImpacts } from '../../shared/lan-change-impact'
import {
  lanOverlaps,
  type LanImpactWarning,
  type LanCollaboration,
  type LanActivity,
  type LanOverlap,
  type LanOverlapCommand,
  type LanOverlapDecision
} from '../../shared/lan-collaboration'
import { IMPACT_PROTOCOL, supportsOverlaps, type PublishResult } from './protocol'

export type ActivityShare = {
  generation: string
  id: string
  allowed: string[]
  end: number
  expires: number
  value: LanActivity
}
export function recordImpactObservation(
  client: OfflineTeamProjectClient,
  scope: TeamProjectScope,
  actorId: string,
  impact: LanImpactWarning,
  saved: LanOverlapDecision
) {
  const { ownerId, taskId, sourceTaskId, kind, basis } = impact
  const result = client.appendObservation(scope.projectId, {
    schemaVersion: 1,
    eventType: 'DEPENDENCY_IMPACT',
    eventId: randomUUID(),
    correlationId: saved.warningId,
    teamId: scope.teamId,
    projectId: scope.projectId,
    taskId,
    actor: { type: 'human', id: actorId },
    timestamp: new Date(saved.recordedAt).toISOString(),
    summary: 'Potential task dependency impact',
    payload: { ownerId, taskId, sourceTaskId, kind, basis }
  } satisfies TeamDevelopmentEvent)
  if (result.status !== 'accepted') {
    throw new Error('Could not record impact observation')
  }
}
type RecordDecision = (
  input: Pick<LanOverlapDecision, 'warningId' | 'revision' | 'decision' | 'taskIds'>,
  impact?: LanImpactWarning
) => LanOverlapDecision | null

// A warning lives only while the same grant on every participating device remains active.
export function createOverlapReview() {
  let active = new Map<string, { key: string; warning: LanOverlap }>()
  let impacts = new Map<string, LanImpactWarning>()
  return {
    reconcile(shares: ActivityShare[], live: LanCollaboration) {
      const generations = new Map(shares.map((s) => [s.value.deviceId, s.generation]))
      const next = new Map<string, { key: string; warning: LanOverlap }>()
      for (const row of lanOverlaps(shares.map((s) => s.value))) {
        const key = JSON.stringify(
          row.participants.map((p) => [p.deviceId, p.taskId, generations.get(p.deviceId)])
        )
        const prior = active.get(row.path)
        next.set(
          row.path,
          prior?.key === key
            ? prior
            : { key, warning: { ...row, id: randomUUID(), revision: 0, status: 'open' } }
        )
      }
      active = next
      const updated = new Map<string, LanImpactWarning>()
      for (const row of lanChangeImpacts(live)) {
        const sources = shares.filter(
          (s) => s.value.taskId === row.sourceTaskId && s.value.paths.includes(row.path)
        )
        const assignment = live.ownership?.assignments.find((a) => a.taskId === row.taskId)
        const key = JSON.stringify([
          row,
          assignment?.revision,
          sources.map((s) => s.generation),
          row.basis === 'directory' ? generations.get(row.ownerId) : null
        ])
        updated.set(
          key,
          impacts.get(key) ?? { ...row, id: randomUUID(), revision: 0, status: 'open' }
        )
      }
      impacts = updated
    },
    view(peer: { deviceId: string; role: string; protocol?: string }) {
      const host = peer.role === 'host'
      if (!host && !supportsOverlaps(peer.protocol ?? '')) {
        return {}
      }
      const overlaps = Array.from(active.values(), (entry) => entry.warning)
      return host || peer.protocol === IMPACT_PROTOCOL
        ? {
            overlaps,
            impacts: [...impacts.values()].filter((row) => host || row.ownerId === peer.deviceId)
          }
        : { overlaps }
    },
    decide(input: LanOverlapCommand, record: RecordDecision): PublishResult {
      const impact = [...impacts.values()].find((row) => row.id === input.warningId)
      const warning = impact ?? active.get(input.path)?.warning
      if (!warning || warning.id !== input.warningId || warning.path !== input.path) {
        return 'conflict'
      }
      const { warningId, revision, decision } = input
      if (
        revision !== warning.revision &&
        !(
          revision + 1 === warning.revision &&
          (decision === 'reopened' ? 'open' : decision) === warning.status
        )
      ) {
        return 'conflict'
      }
      const taskIds =
        'participants' in warning
          ? [...new Set(warning.participants.map((p) => p.taskId))].sort()
          : [warning.taskId, warning.sourceTaskId].sort()
      const receipt = record({ warningId, revision, decision, taskIds }, impact)
      if (!receipt) {
        return 'conflict'
      }
      warning.revision = receipt.revision
      warning.operatorId = receipt.operatorId
      warning.recordedAt = receipt.recordedAt
      warning.status = receipt.decision === 'reopened' ? 'open' : receipt.decision
      return 'ok'
    }
  }
}
