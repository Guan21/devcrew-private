import { randomUUID } from 'node:crypto'
import {
  lanOverlaps,
  type LanActivity,
  type LanOverlap,
  type LanOverlapCommand,
  type LanOverlapDecision
} from '../../shared/lan-collaboration'
import type { PublishResult } from './protocol'

type Share = { generation: string; value: LanActivity }
type RecordDecision = (
  input: Pick<LanOverlapDecision, 'warningId' | 'revision' | 'decision' | 'taskIds'>
) => LanOverlapDecision | null

// A warning lives only while the same grant on every participating device remains active.
export function createOverlapReview() {
  let active = new Map<string, { key: string; warning: LanOverlap }>()
  return {
    reconcile(shares: Share[]) {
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
    },
    view: () => Array.from(active.values(), (entry) => entry.warning),
    decide(input: LanOverlapCommand, record: RecordDecision): PublishResult {
      const warning = active.get(input.path)?.warning
      if (!warning || warning.id !== input.warningId) {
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
      const taskIds = [...new Set(warning.participants.map((p) => p.taskId))].sort()
      const receipt = record({ warningId, revision, decision, taskIds })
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
