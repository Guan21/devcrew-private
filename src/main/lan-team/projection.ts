import { createActivityGraph } from '../../shared/activity-graph/activity-graph-reducer'
import { getNodesByType } from '../../shared/activity-graph/activity-graph-query'
import { getProjectTaskContext } from '../../shared/project-state/project-task-context'
import { projectActivityGraphState } from '../../shared/project-state/project-state'
import { replayTeamBatch } from '../offline-team-project-map-client'
import type { LanState } from '../../shared/lan-team'

export function createLanProjection(projectId: string) {
  let state = { graph: createActivityGraph(), cursor: 0 }
  let cached: Pick<LanState, 'snapshot' | 'reviews'> | undefined
  return {
    cursor: () => state.cursor,
    apply(batch: unknown) {
      const next = replayTeamBatch(batch, projectId, state)
      state = next
      cached = undefined
      return next.hasMore
    },
    view(): Pick<LanState, 'snapshot' | 'reviews'> {
      if (!cached) {
        const { graph } = state
        const reviews = getNodesByType(graph, 'task', projectId).flatMap((task) => {
          const context = getProjectTaskContext(graph, task)
          return getNodesByType(context, 'review_package', projectId)
            .filter((r) => r.metadata.status === 'requested')
            .map((r) => ({ taskId: task.metadata.taskId, reviewId: r.metadata.reviewId }))
        })
        cached = { snapshot: projectActivityGraphState(graph, projectId), reviews }
      }
      return cached
    }
  }
}
