import type { ProjectStateSnapshot } from '../../shared/project-state/project-state'
import type { LanCollaboration } from '../../shared/lan-collaboration'
import { createActivityGraph } from '../../shared/activity-graph/activity-graph-reducer'
import { getNodesByType } from '../../shared/activity-graph/activity-graph-query'
import { getProjectTaskContext } from '../../shared/project-state/project-task-context'
import { projectActivityGraphState } from '../../shared/project-state/project-state'
import { replayTeamBatch } from '../offline-team-project-map-client'
import { MAX_LAN_RECENT_EVENTS, type LanState, type LanTaskEvent } from '../../shared/lan-team'
import type { DevelopmentEvent } from '../../shared/development-event-schema'

type TeamView = Pick<LanState, 'snapshot' | 'reviews' | 'recentEvents'>

function deviceUpdate(event: DevelopmentEvent): LanTaskEvent[] {
  const deviceId = /^node-([0-9a-f]{24})$/.exec(event.actor.id)?.[1]
  const { projectId, taskId, eventId, eventType: action, occurredAt } = event
  if (!deviceId || !taskId) {
    return []
  }
  const base = { projectId, taskId, eventId, deviceId, occurredAt }
  switch (action) {
    case 'task.started':
    case 'task.completed':
      return [{ ...base, action }]
    case 'review.requested':
    case 'review.completed':
      return [{ ...base, action, reviewId: event.payload.reviewId }]
    default:
      return []
  }
}

export function createLanProjection(projectId: string) {
  let state = { graph: createActivityGraph(), cursor: 0 }
  let recentEvents: LanTaskEvent[] = []
  let cached: TeamView | undefined
  return {
    cursor: () => state.cursor,
    apply(batch: unknown) {
      const { events, ...next } = replayTeamBatch(batch, projectId, state)
      recentEvents = recentEvents.concat(events.flatMap(deviceUpdate)).slice(-MAX_LAN_RECENT_EVENTS)
      state = next
      cached = undefined
      return next.hasMore
    },
    view(): TeamView {
      if (!cached) {
        const { graph } = state
        const reviews = getNodesByType(graph, 'task', projectId).flatMap((task) => {
          const context = getProjectTaskContext(graph, task)
          return getNodesByType(context, 'review_package', projectId)
            .filter((r) => r.metadata.status === 'requested')
            .map((r) => ({ taskId: task.metadata.taskId, reviewId: r.metadata.reviewId }))
        })
        cached = { snapshot: projectActivityGraphState(graph, projectId), reviews, recentEvents }
      }
      return cached
    }
  }
}

export function visibleCollaboration(
  live: LanCollaboration,
  snapshot: ProjectStateSnapshot | undefined
) {
  const tasks = new Map(snapshot?.tasks.map((t) => [t.taskId, t]))
  return {
    ...live,
    ...(live.reports ? { reports: live.reports.filter((row) => tasks.has(row.taskId)) } : {}),
    ...(live.impacts
      ? {
          impacts: live.impacts.filter(
            (row) => tasks.has(row.taskId) && tasks.has(row.sourceTaskId)
          )
        }
      : {}),
    ...(live.ownership && !live.ownership.assignments.every((row) => tasks.has(row.taskId))
      ? { ownership: undefined }
      : {}),
    ...(live.dependencies &&
    !live.dependencies.links.every((link) => tasks.has(link.taskId) && tasks.has(link.dependsOn))
      ? { dependencies: undefined }
      : {}),
    ...(live.overlaps
      ? {
          overlaps: live.overlaps.filter((row) =>
            row.participants.every((p) => tasks.has(p.taskId))
          )
        }
      : {}),
    activity: live.activity.filter((item) => tasks.has(item.taskId)),
    inbox: live.inbox.filter((item) =>
      item.refs.every((ref) => tasks.get(item.taskId)?.evidenceRefs.includes(ref))
    )
  }
}
