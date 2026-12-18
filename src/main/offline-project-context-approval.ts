import { ACTIVITY_GRAPH_VERSION, type ActivityGraph } from '../shared/activity-graph/activity-graph'
import { detectChangeImpact } from '../shared/change-impact/detect-change-impact'
import { projectActivityGraphState } from '../shared/project-state/project-state'
import {
  buildManualContextExportPreview,
  type ManualContextExportCandidate,
  type ManualContextExportSelection
} from '../shared/shared-project-context/manual-export-preview'
import type { ContextHandoffRecipient } from '../shared/shared-project-context/manual-handoff-ipc'
import type { OfflineContextHandoffApproval } from './manual-context-handoff-ipc'

type Export = NonNullable<ReturnType<OfflineContextHandoffApproval['readExportSelection']>> & {
  selection: ManualContextExportSelection
  candidate: ManualContextExportCandidate
}

export function createOfflineProjectContextApproval({
  graph,
  projectId,
  handoff,
  recipient,
  includeLinkedImpactReview,
  readNow = Date.now
}: {
  graph: ActivityGraph
  projectId: string
  handoff?: Export
  recipient?: ContextHandoffRecipient
  includeLinkedImpactReview?: boolean
  readNow?: () => number
}): { approval: OfflineContextHandoffApproval; revoke: () => void } {
  if (graph.version !== ACTIVITY_GRAPH_VERSION || !projectId.trim()) {
    throw new Error('An approved project graph is required')
  }
  const projectGraph = {
    version: graph.version,
    nodes: graph.nodes.filter((node) => node.projectId === projectId),
    edges: graph.edges.filter((edge) => edge.projectId === projectId)
  }
  const snapshot = {
    ...projectActivityGraphState(projectGraph, projectId),
    impactSignals: detectChangeImpact(projectGraph)
  }
  const includesTask = (scope: { projectId: string; taskId: string | null }) =>
    scope.projectId === projectId && snapshot.tasks.some((task) => task.taskId === scope.taskId)

  const exportData = handoff && {
    selection: structuredClone(handoff.selection),
    candidate: structuredClone(handoff.candidate),
    impactSession: handoff.impactSession
  }
  const importData = recipient && structuredClone(recipient)
  if (exportData) {
    const { selection, candidate } = exportData
    const preview = buildManualContextExportPreview(selection, candidate, readNow())
    if (!preview.ok || preview.document.kind !== 'handoff' || !includesTask(preview.document)) {
      throw new Error('The approved handoff must match an observed project task')
    }
  }
  if (
    importData &&
    (!includesTask(importData.expected) ||
      !Number.isSafeInteger(importData.generation) ||
      importData.generation < 1)
  ) {
    throw new Error('The approved recipient must match an observed project task')
  }

  const listeners = new Set<() => void>()
  let active = true
  return {
    approval: {
      includeLinkedImpactReview,
      readMap: () => (active ? structuredClone(snapshot) : null),
      readExportSelection: () =>
        active && exportData
          ? {
              selection: structuredClone(exportData.selection),
              candidate: structuredClone(exportData.candidate),
              impactSession: exportData.impactSession
            }
          : null,
      readImportSelection: () => (active && importData ? structuredClone(importData) : null),
      subscribeInvalidation: (retire) => {
        if (active) {
          listeners.add(retire)
        } else {
          retire()
        }
        return () => {
          listeners.delete(retire)
        }
      }
    },
    revoke: () => {
      active = false
      const pending = [...listeners]
      listeners.clear()
      for (const retire of pending) {
        try {
          retire()
        } catch {
          // Continue revoking the remaining consumers.
        }
      }
    }
  }
}
