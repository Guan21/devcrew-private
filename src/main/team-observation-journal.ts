import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { sanitizeCrashReportString } from '../shared/crash-report-redaction'
import { isShareablePath, lanReport } from '../shared/lan-collaboration'
import { ownerDevice, ownerTaskId } from '../shared/lan-ownership'
import { MAX_LAN_RECENT_EVENTS } from '../shared/lan-team'
import { isLanDevice } from './lan-team/access-history'
import {
  parseTeamDevelopmentEvent,
  type TeamDevelopmentEvent
} from '../shared/team-development-event'
import type { ReadMembership, TeamRole } from './offline-team-project-membership'

type Member = NonNullable<ReturnType<ReadMembership>>
type Observation = { sequence: number; event: TeamDevelopmentEvent }
type Append =
  | ({ status: 'accepted' | 'duplicate' } & Observation)
  | { status: 'invalid' | 'denied' | 'request_conflict' }
type Row = {
  sequence: number
  organization_id: string
  team_id: string
  actor_id: string
  client_id: string
  role: TeamRole
  event_id: string
  retry_key: string | null
  event_json: string
}

const lanSummary = 'LAN task report'

function isLanReport(event: TeamDevelopmentEvent, clientId: string) {
  return (
    isLanDevice(event.actor.id, clientId) &&
    lanReport.safeParse({
      deviceId: clientId,
      eventId: event.eventId,
      taskId: event.taskId,
      eventType: event.eventType,
      producer: event.agent?.provider ?? event.actor.type,
      observedAt: event.timestamp
    }).success &&
    event.runId === undefined &&
    event.scope === undefined &&
    event.evidenceRefs === undefined &&
    event.correlationId === undefined &&
    event.idempotencyKey === undefined &&
    Object.keys(event.payload).length === 0 &&
    (event.actor.type === 'agent'
      ? (event.agent?.provider === 'claude' || event.agent?.provider === 'codex') &&
        event.agent.model === undefined
      : !event.agent)
  )
}

function lanMember(member: Member | undefined) {
  return (
    !!member?.role &&
    !!member.organizationId &&
    !!member.teamId &&
    member.projectId === `lan-${member.organizationId}-${member.teamId}` &&
    isLanDevice(member.actorId, member.clientId)
  )
}

// Journal entries are reports by an authenticated device, never task or review commands.
const count = z.int().nonnegative()
const tag = z.string().regex(/^[\w.-]{1,64}$/)
const summaryMetadata = z.strictObject({
  status: tag.optional(),
  severity: tag.optional(),
  result: tag.optional(),
  passed: count.optional(),
  failed: count.optional(),
  skipped: count.optional(),
  counts: z
    .strictObject({
      added: count.optional(),
      removed: count.optional(),
      modified: count.optional()
    })
    .optional(),
  tests: z.array(z.boolean().nullable()).max(128).optional()
})
const impactMetadata = z.strictObject({
  sourceTaskId: ownerTaskId,
  taskId: ownerTaskId,
  ownerId: ownerDevice,
  kind: z.enum(['module', 'api', 'type', 'schema', 'package', 'dependency']),
  basis: z.enum(['directory', 'dependency'])
})

function mayReport(role: TeamRole, event: TeamDevelopmentEvent) {
  return (
    role === 'member' ||
    role === 'tech-lead' ||
    (role === 'reviewer' &&
      (event.eventType === 'REVIEW_FINDING_CREATED' ||
        event.eventType === 'REVIEW_FINDING_RESOLVED'))
  )
}

function metadata(event: TeamDevelopmentEvent): string | null {
  const json = JSON.stringify(event)
  if (
    Buffer.byteLength(json) > 8192 ||
    event.actor.type === 'system' ||
    event.scope?.files?.some((path) => !isShareablePath(path)) ||
    sanitizeCrashReportString(json, json.length) !== json
  ) {
    return null
  }
  if (summaryMetadata.safeParse(event.payload).success) {
    return json
  }
  return event.eventType === 'DEPENDENCY_IMPACT' && impactMetadata.safeParse(event.payload).success
    ? json
    : null
}

function read(row: Row, member: Member, sequence: number): Observation {
  const parsed = parseTeamDevelopmentEvent(JSON.parse(row.event_json))
  if (
    !parsed.ok ||
    row.sequence !== sequence ||
    row.organization_id !== member.organizationId ||
    row.team_id !== member.teamId ||
    parsed.value.teamId !== row.team_id ||
    parsed.value.projectId !== member.projectId ||
    row.actor_id !== parsed.value.actor.id ||
    row.event_id !== parsed.value.eventId ||
    row.retry_key !== (parsed.value.idempotencyKey ?? null) ||
    !mayReport(row.role, parsed.value) ||
    !metadata(parsed.value)
  ) {
    throw new Error('Invalid stored Team observation')
  }
  return { sequence, event: parsed.value }
}

export function prepareTeamObservations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_observations (
      project_id TEXT NOT NULL, sequence INTEGER NOT NULL CHECK (sequence>0),
      organization_id TEXT NOT NULL, team_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, client_id TEXT NOT NULL, role TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, event_id TEXT NOT NULL, retry_key TEXT,
      event_json TEXT NOT NULL,
      PRIMARY KEY(project_id,sequence),
      UNIQUE(project_id,event_id),
      UNIQUE(project_id,actor_id,client_id,retry_key)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS team_recent_lan_reports ON team_observations(project_id,sequence)
      WHERE json_extract(event_json,'$.summary')='LAN task report';
  `)
  const head = db.prepare(
    'SELECT COALESCE(MAX(sequence),0) AS cursor FROM team_observations WHERE project_id=?'
  )
  const find = db.prepare(`
    SELECT * FROM team_observations WHERE (project_id=? AND event_id=?)
      OR (project_id=? AND actor_id=? AND client_id=? AND retry_key=?)
  `)
  const insert = db.prepare(`
    INSERT INTO team_observations (project_id, sequence, organization_id, team_id,
      actor_id, client_id, role, recorded_at, event_id, retry_key, event_json)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)
  `)
  const batch = db.prepare(`
    SELECT * FROM team_observations WHERE project_id=? AND sequence>? ORDER BY sequence LIMIT 101
  `)
  const recent = db.prepare(`
    SELECT * FROM team_observations WHERE project_id=? AND json_extract(event_json,'$.summary')='LAN task report'
    ORDER BY sequence DESC LIMIT ?
  `)

  function save(
    authorize: ReadMembership,
    projectId: string,
    event: TeamDevelopmentEvent,
    json: string
  ): Append {
    const member = authorize(projectId)
    if (
      !member?.role ||
      !member.canPublish ||
      !member.organizationId ||
      !member.teamId ||
      !mayReport(member.role, event)
    ) {
      return { status: 'denied' }
    }
    const { actorId, clientId, teamId, organizationId, role } = member
    if (event.actor.id !== actorId || event.teamId !== teamId || event.projectId !== projectId) {
      return { status: 'invalid' }
    }
    if (event.summary === lanSummary && (!lanMember(member) || !isLanReport(event, clientId))) {
      return { status: 'invalid' }
    }
    const retry = event.idempotencyKey ?? null
    const old = find.get(projectId, event.eventId, projectId, actorId, clientId, retry) as
      | Row
      | undefined
    if (old) {
      const entry = read(old, member, old.sequence)
      return old.client_id === clientId && isDeepStrictEqual(entry.event, JSON.parse(json))
        ? { status: 'duplicate', ...entry }
        : { status: 'request_conflict' }
    }
    const sequence = Number(head.get(projectId)?.cursor) + 1
    if (!Number.isSafeInteger(sequence)) {
      throw new Error('Observation sequence exhausted')
    }
    insert.run(
      projectId,
      sequence,
      organizationId,
      teamId,
      actorId,
      clientId,
      role,
      Date.now(),
      event.eventId,
      retry,
      json
    )
    return { status: 'accepted', sequence, event }
  }

  return (authorize: ReadMembership) => ({
    appendObservation(projectId: string, raw: unknown): Append {
      if (!authorize(projectId)?.role) {
        return { status: 'denied' }
      }
      const parsed = parseTeamDevelopmentEvent(raw)
      if (!parsed.ok) {
        return { status: 'invalid' }
      }
      const json = metadata(parsed.value)
      if (!json) {
        return { status: 'invalid' }
      }
      // A host overlap decision and its evidence share the caller's transaction.
      if (db.isTransaction) {
        return save(authorize, projectId, parsed.value, json)
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = save(authorize, projectId, parsed.value, json)
        db.exec('COMMIT')
        return result
      } catch (error) {
        if (db.isTransaction) {
          db.exec('ROLLBACK')
        }
        throw error
      }
    },
    recentLanReports(projectId: string): TeamDevelopmentEvent[] | null {
      const member = authorize(projectId)
      if (!member || !lanMember(member)) {
        return null
      }
      const rows = recent.all(projectId, MAX_LAN_RECENT_EVENTS) as Row[]
      const events = rows.map((row) => {
        const { event } = read(row, member, row.sequence)
        if (event.summary !== lanSummary || !isLanReport(event, row.client_id)) {
          throw new Error('Invalid stored LAN task report')
        }
        return event
      })
      return lanMember(authorize(projectId)) ? events : null
    },
    readObservations(projectId: string, after = 0) {
      const member = authorize(projectId)
      if (
        !member?.role ||
        !member.teamId ||
        !member.organizationId ||
        !Number.isSafeInteger(after) ||
        after < 0 ||
        after > Number(head.get(projectId)?.cursor)
      ) {
        return null
      }
      const rows = batch.all(projectId, after) as Row[]
      const entries = rows.slice(0, 100).map((row, index) => read(row, member, after + index + 1))
      return authorize(projectId)
        ? { entries, cursor: entries.at(-1)?.sequence ?? after, hasMore: rows.length > 100 }
        : null
    }
  })
}
