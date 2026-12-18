import type { ChangeImpactSignal } from '../change-impact/change-impact'
import type { ProjectStateSnapshot } from '../project-state/project-state'
import type { ManualContextExportPreview } from './manual-export-preview'
import type { ManualHandoffReadResult } from './manual-handoff-receiver'

export const OFFLINE_CONTEXT_HANDOFF_CHANNEL = 'offline-context:handoff'
export const OFFLINE_TEAM_MAP_CHANNEL = 'offline-context:team-map'
export const OFFLINE_CONTEXT_RETIRE_CHANNEL = 'offline-context:retired'

export type ReviewedContextHandoff = Readonly<{ json: string; selectionGeneration: number }>
export type ContextHandoffPin = Readonly<{ sha256: string }>
export type ContextHandoffTask = Readonly<{ projectId: string; taskId: string }>
type ReceivedHandoff = Extract<ManualHandoffReadResult, { ok: true }>['value']
export type ContextHandoffRecipient = Readonly<{
  expected: Pick<
    ReceivedHandoff,
    'projectId' | 'taskId' | 'contextId' | 'revision' | 'targetProvider'
  >
  generation: number
}>
export type OfflineProjectMapSnapshot = ProjectStateSnapshot & {
  impactSignals?: readonly ChangeImpactSignal[]
}

export type OfflineContextHandoffApi = {
  loadMap(projectId: string): Promise<OfflineProjectMapSnapshot | null>
  watchMap?(
    projectId: string,
    listener: (snapshot: OfflineProjectMapSnapshot | null) => void
  ): () => void
  onRetired(listener: () => void): () => void
  preview(
    scope: ContextHandoffTask
  ): Promise<ManualContextExportPreview | { ok: false; reason: string }>
  save(
    reviewed: ReviewedContextHandoff
  ): Promise<{ ok: true; pin: ContextHandoffPin } | { ok: false; reason: string }>
  recipient(
    scope: ContextHandoffTask
  ): Promise<{ ok: true; recipient: ContextHandoffRecipient } | { ok: false; reason: string }>
  open(
    pin: ContextHandoffPin,
    recipient: ContextHandoffRecipient
  ): Promise<ManualHandoffReadResult | { ok: false; reason: string }>
}
