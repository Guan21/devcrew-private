import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../../shared/development-event-schema'
import { createLanProjection } from './projection'

const projectId = 'p'
const deviceId = 'a'.repeat(24)
function row(sequence: number) {
  return {
    sequence,
    event: {
      version: DEVELOPMENT_EVENT_VERSION,
      eventType: 'task.started',
      taskId: 'one',
      projectId,
      source: 'offline-team-journal',
      actor: { type: 'human', id: `node-${deviceId}` },
      occurredAt: '2026-12-16T00:00:00Z',
      eventId: randomUUID(),
      payload: {}
    }
  }
}
function batch(...entries: ReturnType<typeof row>[]) {
  return { type: 'events', entries, cursor: entries.at(-1)!.sequence, hasMore: false }
}
it('keeps only the last 48 validated device updates in journal order without losing evidence', () => {
  const projection = createLanProjection(projectId)
  const first = Array.from({ length: 50 }, (_, i) => row(i + 1))
  projection.apply(batch(...first))
  const last = row(51)
  projection.apply(batch(last))
  const { recentEvents, snapshot } = projection.view()
  expect(recentEvents).toHaveLength(48)
  expect(recentEvents?.[0]?.eventId).toBe(first[3].event.eventId)
  expect(recentEvents?.at(-1)).toEqual({
    projectId,
    taskId: 'one',
    deviceId,
    eventId: last.event.eventId,
    action: 'task.started',
    occurredAt: last.event.occurredAt
  })
  expect(snapshot?.tasks[0].evidenceRefs).toHaveLength(51)
})

it('never shows a partial or foreign page and does not treat arbitrary actor labels as device IDs', () => {
  const projection = createLanProjection(projectId)
  const unbound = row(1)
  unbound.event.actor.id = 'unverified-label'
  projection.apply(batch(unbound))
  const foreign = row(3)
  foreign.event.projectId = 'foreign'
  expect(() => projection.apply(batch(row(2), foreign))).toThrow()
  expect(projection.view().recentEvents).toEqual([])
  projection.apply(batch(row(2)))
  expect(projection.view().recentEvents).toHaveLength(1)
})
