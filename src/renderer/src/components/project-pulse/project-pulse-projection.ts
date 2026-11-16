import type { DevelopmentEvent } from '../../../../shared/development-event-types'
import { projectEventToTimelineItem } from './project-pulse-item-projection'
import type {
  ProjectPulseSummary,
  TimelineFilters,
  TimelineItemViewModel,
  TimelineTimeWindow
} from './project-pulse-types'

export type {
  ProjectPulseSummary,
  TimelineFilters,
  TimelineItemActorViewModel,
  TimelineItemCategory,
  TimelineItemStatus,
  TimelineItemViewModel,
  TimelineTimeWindow
} from './project-pulse-types'

function firstEventsByIdentity(events: readonly DevelopmentEvent[]): DevelopmentEvent[] {
  const seen = new Set<string>()
  return events.filter((event) => {
    const key = JSON.stringify([event.projectId, event.eventId])
    if (seen.has(key)) {
      return false
    }
    seen.add(key)
    return true
  })
}

export function projectDevelopmentEventsToTimeline(
  events: readonly DevelopmentEvent[]
): TimelineItemViewModel[] {
  return firstEventsByIdentity(events)
    .map((event, index) => ({ item: projectEventToTimelineItem(event), index }))
    .sort((a, b) => b.item.occurredAtMs - a.item.occurredAtMs || a.index - b.index)
    .map(({ item }) => item)
}

function timeWindowMs(window: TimelineTimeWindow | undefined): number | null {
  if (!window || window === 'all') {
    return null
  }
  return window === '24h' ? 24 * 60 * 60 * 1000 : 7 * 24 * 60 * 60 * 1000
}

export function filterTimelineItems(
  items: readonly TimelineItemViewModel[],
  filters: TimelineFilters,
  nowMs = Date.now()
): TimelineItemViewModel[] {
  const maxAge = timeWindowMs(filters.timeWindow)
  return items.filter((item) => {
    if (filters.category && filters.category !== 'all' && item.category !== filters.category) {
      return false
    }
    if (filters.eventType && filters.eventType !== 'all' && item.eventType !== filters.eventType) {
      return false
    }
    if (filters.actorId && filters.actorId !== 'all' && item.actor.id !== filters.actorId) {
      return false
    }
    if (filters.taskId && filters.taskId !== 'all' && item.related.taskId !== filters.taskId) {
      return false
    }
    return maxAge === null || (item.occurredAtMs <= nowMs && nowMs - item.occurredAtMs <= maxAge)
  })
}

type LifecycleObservation = {
  occurredAtMs: number
  eventId: string
  active: boolean
}

function observeLifecycle(
  latest: Map<string, LifecycleObservation>,
  identity: readonly string[],
  event: DevelopmentEvent,
  active: boolean
): void {
  const occurredAtMs = Date.parse(event.occurredAt)
  if (Number.isNaN(occurredAtMs)) {
    return
  }
  const key = JSON.stringify([event.projectId, ...identity])
  const previous = latest.get(key)
  // Match Activity Graph's timestamp and event-ID ordering for late arrivals.
  if (
    !previous ||
    occurredAtMs > previous.occurredAtMs ||
    (occurredAtMs === previous.occurredAtMs && event.eventId > previous.eventId)
  ) {
    latest.set(key, { occurredAtMs, eventId: event.eventId, active })
  }
}

function activeCount(lifecycle: ReadonlyMap<string, LifecycleObservation>): number {
  let count = 0
  for (const observation of lifecycle.values()) {
    if (observation.active) {
      count++
    }
  }
  return count
}

export function projectPulseSummary(events: readonly DevelopmentEvent[]): ProjectPulseSummary {
  const tasks = new Map<string, LifecycleObservation>()
  const agents = new Map<string, LifecycleObservation>()
  const reviews = new Map<string, LifecycleObservation>()
  const failures = new Set<string>()

  for (const event of firstEventsByIdentity(events)) {
    switch (event.eventType) {
      case 'task.started':
      case 'task.completed':
        if (event.taskId) {
          observeLifecycle(tasks, [event.taskId], event, event.eventType === 'task.started')
        }
        break
      case 'agent.started':
      case 'agent.completed':
      case 'agent.failed':
        observeLifecycle(
          agents,
          [event.payload.agentId],
          event,
          event.eventType === 'agent.started'
        )
        break
      case 'review.requested':
      case 'review.completed':
        observeLifecycle(
          reviews,
          [event.payload.provider, event.payload.reviewId],
          event,
          event.eventType === 'review.requested'
        )
        break
    }
    if (
      event.eventType === 'agent.failed' ||
      (event.eventType === 'test.completed' && event.payload.status === 'failed')
    ) {
      failures.add(JSON.stringify([event.projectId, event.eventId]))
    }
  }

  const activeTasks = activeCount(tasks)
  return {
    activeTasks,
    activeAgents: activeCount(agents),
    pendingReviews: activeCount(reviews),
    recentFailures: failures.size,
    recentlyCompletedTasks: tasks.size - activeTasks
  }
}
