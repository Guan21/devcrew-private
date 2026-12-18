import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { isTeamObservation, readRow, type JournalRow } from './offline-team-project-projection'
import type { DatabaseSync } from 'node:sqlite'
import { parseDevelopmentEvent, type DevelopmentEvent } from '../shared/development-event-schema'
import { parseTeamDevelopmentEvent } from '../shared/team-development-event'
import type { ReadMembership } from './offline-team-project-membership'

type PublishResult =
  | { status: 'accepted' | 'duplicate'; sequence: number; event: DevelopmentEvent }
  | { status: 'denied' | 'invalid' | 'request_conflict' | 'review_conflict' }

type Member = NonNullable<ReturnType<ReadMembership>>

// Only human task actions have a lossless state mapping to the existing journal.
function readObservation(request: unknown, member: Member): DevelopmentEvent | undefined {
  if (!request || typeof request !== 'object' || !('schemaVersion' in request)) {
    const legacy = parseDevelopmentEvent(request)
    return legacy.ok ? legacy.value : undefined
  }
  const parsed = parseTeamDevelopmentEvent(request)
  if (!parsed.ok) {
    return undefined
  }
  const { teamId, projectId, actor, eventId, taskId, eventType, timestamp, payload, ...extra } =
    parsed.value
  if (
    teamId !== member.teamId ||
    !member.role ||
    actor.type !== 'human' ||
    !taskId ||
    Object.keys(extra).some((key) => key !== 'schemaVersion' && key !== 'summary')
  ) {
    return undefined
  }
  const start = eventType === 'TASK_STARTED' && Object.keys(payload).length === 0
  const done =
    eventType === 'TASK_STATUS_CHANGED' &&
    payload.status === 'completed' &&
    Object.keys(payload).length === 1
  if (!start && !done) {
    return undefined
  }
  return {
    version: 1,
    projectId,
    actor: { type: 'human', id: actor.id },
    eventId,
    taskId,
    occurredAt: timestamp,
    eventType: start ? 'task.started' : 'task.completed',
    source: 'lan-team',
    payload: {}
  }
}

function permitsTeamAction(member: Member, event: DevelopmentEvent) {
  if (!member.canPublish) {
    return false
  }
  switch (event.eventType) {
    case 'task.started':
    case 'task.completed':
      return member.role === undefined || member.role === 'member' || member.role === 'tech-lead'
    case 'review.requested':
      return member.role === 'tech-lead'
    case 'review.completed':
      return member.role === 'reviewer'
    default:
      return false
  }
}

export function prepareTeamActions(db: DatabaseSync, head: (project: string) => number) {
  const findRequest = db.prepare(`
      SELECT sequence, actor_id, request_id, request_json, event_json FROM team_project_events
      WHERE project_id = ? AND actor_id = ? AND client_id = ? AND request_id = ?
    `)
  const insert = db.prepare(`
      INSERT INTO team_project_events
      (project_id, sequence, actor_id, client_id, request_id, request_json, event_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `)

  db.exec(`
    CREATE TABLE IF NOT EXISTS team_project_reviews (
      project_id TEXT NOT NULL, review_id TEXT NOT NULL, task_id TEXT NOT NULL,
      requester TEXT NOT NULL, requested_at INTEGER NOT NULL, completed_by TEXT,
      PRIMARY KEY(project_id, review_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS team_project_audit (
      organization_id TEXT NOT NULL, team_id TEXT NOT NULL, project_id TEXT NOT NULL,
      sequence INTEGER NOT NULL, actor_id TEXT NOT NULL, client_id TEXT NOT NULL,
      role TEXT NOT NULL, action TEXT NOT NULL, event_id TEXT NOT NULL, recorded_at INTEGER NOT NULL,
      PRIMARY KEY(project_id, sequence)
    ) STRICT;
  `)
  const taskExists = db.prepare(`
    SELECT 1 FROM team_project_events WHERE project_id=? AND
    json_extract(event_json,'$.taskId')=? AND json_extract(event_json,'$.eventType')='task.started' LIMIT 1
  `)
  const request = db.prepare(`
    INSERT INTO team_project_reviews(project_id,review_id,task_id,requester,requested_at) VALUES (?,?,?,?,?)
    ON CONFLICT(project_id, review_id) DO NOTHING
  `)
  const complete = db.prepare(`
    UPDATE team_project_reviews SET completed_by=?
    WHERE project_id=? AND review_id=? AND task_id=? AND completed_by IS NULL AND requester<>?
    RETURNING requested_at
  `)
  const append = db.prepare(`
    INSERT INTO team_project_audit (organization_id,team_id,project_id,sequence,actor_id,client_id,role,action,event_id,recorded_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `)
  const latest = db.prepare(
    'SELECT recorded_at FROM team_project_audit WHERE project_id=? ORDER BY sequence DESC LIMIT 1'
  )
  const read = db.prepare(`
    SELECT organization_id AS organizationId, team_id AS teamId, project_id AS projectId, sequence,
      actor_id AS actorId, client_id AS clientId, role, action, event_id AS eventId, recorded_at AS recordedAt
    FROM team_project_audit WHERE project_id=? AND sequence>? ORDER BY sequence LIMIT 100
  `)
  return {
    publish(authorize: ReadMembership, projectId: string, request: unknown): PublishResult {
      const member = authorize(projectId)
      if (!member?.canPublish) {
        return { status: 'denied' }
      }
      const event = readObservation(request, member)
      if (
        !event ||
        event.projectId !== projectId ||
        event.actor.id !== member.actorId ||
        !isTeamObservation(event)
      ) {
        return { status: 'invalid' }
      }
      if (!permitsTeamAction(member, event)) {
        return { status: 'denied' }
      }
      const observed: DevelopmentEvent = {
        ...event,
        actor: { type: 'human', id: member.actorId },
        source: 'offline-team-journal'
      }
      const requestJson = JSON.stringify(observed)
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = authorize(projectId)
        if (
          !current ||
          !permitsTeamAction(current, event) ||
          current.teamId !== member.teamId ||
          current.organizationId !== member.organizationId ||
          current.actorId !== member.actorId ||
          current.clientId !== member.clientId
        ) {
          db.exec('ROLLBACK')
          return { status: 'denied' }
        }
        const requestKey = [member.actorId, member.clientId, event.eventId] as const
        const old = findRequest.get(projectId, ...requestKey) as JournalRow | undefined
        let result: PublishResult
        if (old) {
          const entry = readRow(old, projectId)
          result =
            old.request_json === requestJson ||
            isDeepStrictEqual(JSON.parse(old.request_json), JSON.parse(requestJson))
              ? { status: 'duplicate', ...entry }
              : { status: 'request_conflict' }
        } else {
          const sequence = head(projectId) + 1
          if (!Number.isSafeInteger(sequence)) {
            throw new Error('Project event sequence exhausted')
          }
          const record = { ...observed, eventId: randomUUID() }
          if (!this.record(current, sequence, record)) {
            db.exec('ROLLBACK')
            return { status: 'review_conflict' }
          }
          insert.run(projectId, sequence, ...requestKey, requestJson, JSON.stringify(record))
          result = { status: 'accepted', sequence, event: record }
        }
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    },

    audit(member: Member | undefined, after: number) {
      return member?.role === 'admin' && Number.isSafeInteger(after) && after >= 0
        ? read.all(member.projectId, after)
        : null
    },
    // The caller holds the same write transaction as the event and deduplication record.
    record(member: Member, sequence: number, event: DevelopmentEvent) {
      if (!member.role) {
        return true
      }
      const { organizationId, teamId, projectId, actorId, clientId, role } = member
      if (!organizationId || !teamId || !event.taskId) {
        return false
      }
      // The reducer must preserve committed order even when client clocks disagree.
      const time = Math.max(Date.now(), Number(latest.get(projectId)?.recorded_at ?? 0) + 1)
      event.occurredAt = new Date(time).toISOString()
      if (event.eventType === 'review.requested') {
        if (
          !taskExists.get(projectId, event.taskId) ||
          !request.run(projectId, event.payload.reviewId, event.taskId, actorId, time).changes
        ) {
          return false
        }
      }
      if (event.eventType === 'review.completed') {
        const row = complete.get(actorId, projectId, event.payload.reviewId, event.taskId, actorId)
        if (!row) {
          return false
        }
      }
      append.run(
        organizationId,
        teamId,
        projectId,
        sequence,
        actorId,
        clientId,
        role,
        event.eventType,
        event.eventId,
        time
      )
      return true
    }
  }
}
