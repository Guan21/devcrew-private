import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { DEVELOPMENT_EVENT_VERSION } from '../shared/development-event-schema'
import { openOfflineTeamProjectJournal } from './offline-team-project-journal'

it('persists a scoped stream across clients and reconnect without duplicating logical events', () => {
  const directory = mkdtempSync(join(tmpdir(), 'team-project-journal-'))
  const filename = join(directory, 'team.db')
  const projectId = 'project-a'
  const writer = { projectId, actorId: 'alice', clientId: 'client-a', canPublish: true }
  const reviewer = { projectId, actorId: 'bob', clientId: 'client-b', canPublish: false }
  let reviewerActive = true
  const readReviewer = (requested: string) =>
    reviewerActive && requested === projectId ? reviewer : undefined
  const event = {
    version: DEVELOPMENT_EVENT_VERSION,
    eventId: 'request-start',
    eventType: 'task.started',
    occurredAt: '2026-11-21T00:00:00Z',
    projectId,
    taskId: 'task-a',
    actor: { type: 'human', id: 'alice' },
    source: 'test-client',
    payload: {}
  }
  const first = openOfflineTeamProjectJournal(filename)
  const second = openOfflineTeamProjectJournal(filename)
  let receiverOpen = true
  try {
    const publish = first.connect(() => writer).publish
    const receive = second.connect(readReviewer)
    expect(receive.readMap(projectId)?.cursor).toBe(0)
    expect(receive.pull(projectId, 1)).toBeNull()
    expect(receive.publish(projectId, event)).toEqual({ status: 'denied' })
    expect(publish('project-b', event)).toEqual({ status: 'denied' })
    expect(publish(projectId, { ...event, actor: { type: 'human', id: 'bob' } })).toEqual({
      status: 'invalid'
    })
    expect(publish(projectId, { ...event, payload: { title: 'Not part of this pilot' } })).toEqual({
      status: 'invalid'
    })

    const accepted = publish(projectId, event)
    expect(accepted).toMatchObject({ status: 'accepted', sequence: 1 })
    if (accepted.status !== 'accepted') {
      throw new Error('Expected a durable event')
    }
    expect(accepted.event.eventId).not.toBe(event.eventId)
    expect(publish(projectId, event)).toEqual({ ...accepted, status: 'duplicate' })
    expect(publish(projectId, { ...event, taskId: 'task-b' })).toEqual({
      status: 'request_conflict'
    })
    expect(receive.pull(projectId, 0)).toEqual({
      entries: [{ sequence: 1, event: accepted.event }],
      cursor: 1,
      hasMore: false
    })
    expect(receive.readMap(projectId)?.snapshot.tasks[0]?.lifecycle).toBe('started')
    expect(receive.pull('project-b', 0)).toBeNull()

    second.close()
    receiverOpen = false
    expect(
      publish(projectId, {
        ...event,
        eventId: 'request-complete',
        eventType: 'task.completed',
        occurredAt: '2026-11-21T00:01:00Z'
      })
    ).toMatchObject({ status: 'accepted', sequence: 2 })

    const reopened = openOfflineTeamProjectJournal(filename)
    try {
      const resume = reopened.connect(readReviewer)
      expect(resume.pull(projectId, 3)).toBeNull()
      expect(resume.pull(projectId, 2)).toEqual({ entries: [], cursor: 2, hasMore: false })
      expect(resume.pull(projectId, 1)).toMatchObject({
        entries: [{ sequence: 2, event: { eventType: 'task.completed' } }],
        cursor: 2,
        hasMore: false
      })
      expect(resume.readMap(projectId)).toMatchObject({
        cursor: 2,
        snapshot: { projectId, tasks: [{ taskId: 'task-a', lifecycle: 'completed' }] }
      })
      reviewerActive = false
      expect(resume.pull(projectId, 2)).toBeNull()
      expect(resume.readMap(projectId)).toBeNull()
      expect(reopened.connect(readReviewer).pull(projectId, 0)).toBeNull()
    } finally {
      reopened.close()
    }
  } finally {
    if (receiverOpen) {
      second.close()
    }
    first.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
