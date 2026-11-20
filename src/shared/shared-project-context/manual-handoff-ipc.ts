import type { ManualContextExportPreview } from './manual-export-preview'
import type { ManualHandoffReadResult } from './manual-handoff-receiver'

export const OFFLINE_CONTEXT_HANDOFF_CHANNEL = 'offline-context:handoff'

export type ReviewedContextHandoff = Readonly<{ json: string; selectionGeneration: number }>
export type ContextHandoffPin = Readonly<{ sha256: string }>
export type ContextHandoffTask = Readonly<{ projectId: string; taskId: string }>
export type OfflineContextHandoffApi = {
  preview(
    scope: ContextHandoffTask
  ): Promise<ManualContextExportPreview | { ok: false; reason: string }>
  save(
    reviewed: ReviewedContextHandoff
  ): Promise<{ ok: true; pin: ContextHandoffPin } | { ok: false; reason: string }>
  open(pin: ContextHandoffPin): Promise<ManualHandoffReadResult | { ok: false; reason: string }>
}
