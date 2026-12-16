import { z } from 'zod'
import { activityGraphNodeId } from '../shared/activity-graph/activity-graph-identities'
import type { ActivityGraph } from '../shared/activity-graph/activity-graph'
import { applyActivityGraphUpdate } from '../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../shared/activity-graph/development-event-to-activity-graph'
import { assertDevelopmentEvent, type DevelopmentEvent } from '../shared/development-event-schema'

export function isTeamObservation(event: DevelopmentEvent) {
  if (
    event.actor.type !== 'human' ||
    !event.actor.id.isWellFormed() ||
    event.actor.provider ||
    !event.taskId?.isWellFormed() ||
    !event.projectId.isWellFormed() ||
    event.sessionId
  ) {
    return false
  }
  switch (event.eventType) {
    case 'task.started':
    case 'task.completed':
      return Object.keys(event.payload).length === 0
    case 'review.requested':
    case 'review.completed':
      return (
        event.payload.provider === 'team' &&
        /^[A-Za-z0-9_-]{1,96}$/.test(event.payload.reviewId) &&
        event.eventType === `review.${event.payload.status}` &&
        Object.keys(event.payload).length === 3
      )
    default:
      return false
  }
}

const serverId = z.uuid()

export function validateTeamEvent(raw: unknown, projectId: string) {
  const event = assertDevelopmentEvent(raw)
  if (
    event.projectId !== projectId ||
    event.source !== 'offline-team-journal' ||
    !isTeamObservation(event) ||
    !serverId.safeParse(event.eventId).success ||
    event.eventId !== event.eventId.toLowerCase() ||
    (raw as DevelopmentEvent).eventId !== event.eventId
  ) {
    throw new Error('Invalid Team event scope or identity')
  }
  return event
}

export type JournalRow = { sequence: number; actor_id: string; event_json: string }

export function readRow(row: JournalRow, projectId: string, expectedSequence?: number) {
  const event = validateTeamEvent(JSON.parse(row.event_json), projectId)
  if (
    !Number.isSafeInteger(row.sequence) ||
    row.sequence < 1 ||
    (expectedSequence !== undefined && row.sequence !== expectedSequence) ||
    row.actor_id !== event.actor.id
  ) {
    throw new Error('Invalid Team journal sequence or actor')
  }
  return { sequence: row.sequence, event }
}

// The graph reducer keeps nodes sorted by ID. Every journal event creates one evidence node.
function hasEvidence(graph: ActivityGraph, projectId: string, eventId: string) {
  const key = activityGraphNodeId(projectId, 'evidence', eventId)
  let low = 0,
    high = graph.nodes.length
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    const id = graph.nodes[mid]!.id
    if (id === key) {
      return true
    }
    if (id < key) {
      low = mid + 1
    } else {
      high = mid
    }
  }
  return false
}

export function applyTeamEvent(graph: ActivityGraph, event: DevelopmentEvent, projectId: string) {
  const update = projectDevelopmentEventToGraphUpdates(event)
  if (!update || update.projectId !== projectId || hasEvidence(graph, projectId, event.eventId)) {
    throw new Error('Project event journal contains an invalid entry')
  }
  return applyActivityGraphUpdate(graph, update)
}
