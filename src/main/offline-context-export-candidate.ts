import type { ProjectStateSnapshot } from '../shared/project-state/project-state'
import type {
  ManualContextExportCandidate,
  ManualContextExportPreview,
  ManualContextExportSelection
} from '../shared/shared-project-context/manual-export-preview'
import { buildManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import type { ContextProvider } from '../shared/shared-project-context/context-v1'

export type OfflineContextExportCandidate = Readonly<{
  selection: ManualContextExportSelection
  candidate: ManualContextExportCandidate
  preview: Extract<ManualContextExportPreview, { ok: true }>
}>

export function createOfflineContextExportCandidate(
  snapshot: ProjectStateSnapshot,
  projectId: string,
  taskId: string,
  options: {
    contextId: string
    selectionGeneration: number
    nowMs: number
    targetProvider?: ContextProvider
  }
): OfflineContextExportCandidate | null {
  const { contextId, selectionGeneration, nowMs, targetProvider = 'codex' } = options
  if (
    snapshot.projectId !== projectId ||
    !projectId ||
    !taskId ||
    !Number.isSafeInteger(selectionGeneration) ||
    selectionGeneration < 1 ||
    !Number.isSafeInteger(nowMs) ||
    nowMs < 0 ||
    !snapshot.tasks.every((task) => task.projectId === projectId)
  ) {
    return null
  }
  const matches = snapshot.tasks.filter((task) => task.taskId === taskId)
  if (matches.length !== 1) {
    return null
  }
  const task = matches[0]!
  const selection: ManualContextExportSelection = {
    projectId,
    taskId,
    kind: 'handoff',
    targetProvider,
    selectionGeneration
  }
  const candidate: ManualContextExportCandidate = {
    contextId,
    projectId,
    taskId,
    kind: 'handoff',
    targetProvider,
    revision: 1,
    selectionGeneration,
    generatedAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + 15 * 60_000).toISOString(),
    source: { provider: 'human', runId: null, provenance: 'manual_unverified' },
    content: {
      goal: 'Review the selected task and its cited evidence',
      completedClaims: [],
      decisions: [],
      relevantFiles: [...task.changedFiles],
      evidenceRefs: [...task.evidenceRefs],
      risks: task.observedSignals.failedTest ? ['Imported events include a failed test'] : [],
      remainingWork: [],
      nextAction: 'Review the cited evidence before continuing'
    }
  }
  const preview = buildManualContextExportPreview(selection, candidate, nowMs)
  return preview.ok ? { selection, candidate, preview } : null
}
