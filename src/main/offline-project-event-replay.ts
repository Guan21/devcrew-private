import { isDeepStrictEqual } from 'node:util'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../shared/activity-graph/development-event-to-activity-graph'

export function replayOfflineProjectEvents(
  events: readonly unknown[],
  signal: AbortSignal,
  expectedProject?: string
) {
  let projectId = expectedProject
  let graph = createActivityGraph()
  const seen = new Map<string, unknown>()
  for (const event of events) {
    signal.throwIfAborted()
    const update = projectDevelopmentEventToGraphUpdates(event)
    if (!update || (projectId !== undefined && update.projectId !== projectId)) {
      throw new Error('One valid Project required')
    }
    projectId = update.projectId
    const evidence = update.upsertNodes.find(
      (node) => node.type === 'evidence' && node.metadata.kind === 'development_event'
    )
    if (!evidence) {
      throw new Error('Missing event identity')
    }
    // A projection can omit fields, so compare the complete input for a repeated evidence ID.
    const id = evidence.sourceEventId
    if (seen.has(id)) {
      if (!isDeepStrictEqual(seen.get(id), event)) {
        throw new Error('Conflicting offline event identity')
      }
      continue
    }
    seen.set(id, event)
    graph = applyActivityGraphUpdate(graph, update)
  }
  if (!projectId) {
    throw new Error('Project required')
  }
  return { graph, projectId }
}
