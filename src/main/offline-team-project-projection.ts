import type { ActivityGraph } from '../shared/activity-graph/activity-graph'
import { applyActivityGraphUpdate } from '../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../shared/activity-graph/development-event-to-activity-graph'
import { assertDevelopmentEvent, type DevelopmentEvent } from '../shared/development-event-schema'

export type JournalRow = { sequence: number; event_json: string }

export function readRow(row: JournalRow) {
  return { sequence: row.sequence, event: assertDevelopmentEvent(JSON.parse(row.event_json)) }
}

export function applyTeamEvent(graph: ActivityGraph, event: DevelopmentEvent, projectId: string) {
  const update = projectDevelopmentEventToGraphUpdates(event)
  if (!update || update.projectId !== projectId) {
    throw new Error('Project event journal contains an invalid entry')
  }
  return applyActivityGraphUpdate(graph, update)
}
