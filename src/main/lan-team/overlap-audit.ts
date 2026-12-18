import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  MAX_LAN_OVERLAP_DECISIONS,
  type LanOverlapDecision,
  type LanOverlapHistory
} from '../../shared/lan-collaboration'
import { lanLabel } from '../../shared/lan-team'
import type {
  prepareOfflineTeamMembership,
  ProjectPrincipal,
  TeamProjectScope
} from '../offline-team-project-membership'
import { readRow, type JournalRow } from '../offline-team-project-projection'
import { isLanDevice } from './access-history'

type Request = Pick<LanOverlapDecision, 'warningId' | 'revision' | 'decision' | 'taskIds'>
const request = z.strictObject({
  warningId: z.uuidv4().refine((id) => id === id.toLowerCase()),
  revision: z.number().int().nonnegative(),
  decision: z.enum(['acknowledged', 'dismissed', 'reopened']),
  taskIds: z
    .array(lanLabel(80))
    .min(1)
    .max(33)
    .refine((ids) => ids.every((id, index) => index === 0 || ids[index - 1]! < id))
})
const entry = request.extend({
  sequence: z.number().int().positive(),
  revision: z.number().int().positive(),
  operatorId: z.string().regex(/^[0-9a-f]{24}$/),
  recordedAt: z.number().int().positive().max(8640000000000000)
})

function decode(row: Record<string, unknown>): LanOverlapDecision {
  if (typeof row.taskIds !== 'string') {
    throw new Error('Invalid overlap record')
  }
  return entry.parse({ ...row, taskIds: JSON.parse(row.taskIds) })
}

function allows(previous: LanOverlapDecision | undefined, action: Request['decision']) {
  switch (previous?.decision) {
    case 'dismissed':
      return action === 'reopened'
    case 'acknowledged':
      return action === 'dismissed' || action === 'reopened'
    default:
      return action !== 'reopened'
  }
}

// Only the local host has this API. A warning ID is ephemeral and never derived from its path.
export function prepareLanOverlapAudit(
  db: DatabaseSync,
  grants: ReturnType<typeof prepareOfflineTeamMembership>
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lan_overlap_audit (
      sequence INTEGER PRIMARY KEY, project_id TEXT NOT NULL REFERENCES team_project_scopes(project_id),
      warning_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK (revision>0),
      decision TEXT NOT NULL CHECK (decision IN ('acknowledged','dismissed','reopened')),
      operator_id TEXT NOT NULL, recorded_at INTEGER NOT NULL, task_ids TEXT NOT NULL,
      UNIQUE(project_id,warning_id,revision)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lan_overlap_recent ON lan_overlap_audit(project_id,operator_id,sequence);
  `)
  const columns = `sequence,warning_id AS warningId,revision,decision,operator_id AS operatorId,
                  recorded_at AS recordedAt,task_ids AS taskIds`
  const latest = db.prepare(`SELECT ${columns} FROM lan_overlap_audit
    WHERE project_id=? AND warning_id=? ORDER BY revision DESC LIMIT 1`)
  const append = db.prepare(`INSERT INTO lan_overlap_audit
    (project_id,warning_id,revision,decision,operator_id,recorded_at,task_ids)
    VALUES(?,?,?,?,?,?,?) RETURNING ${columns}`)
  const history = db.prepare(`SELECT ${columns} FROM lan_overlap_audit
    WHERE project_id=? AND operator_id=? ORDER BY sequence DESC LIMIT ?`)
  const tasks = db.prepare(`
    SELECT sequence,actor_id,request_id,request_json,event_json FROM team_project_events
    WHERE project_id=? AND sequence IN (
      SELECT max(sequence) FROM team_project_events
      WHERE project_id=? AND json_extract(event_json,'$.taskId') IN (SELECT value FROM json_each(?))
      GROUP BY json_extract(event_json,'$.taskId')
    )
  `)
  function authorized(scope: TeamProjectScope, host: ProjectPrincipal) {
    const current = grants.describe(scope.projectId, host)
    return (
      current?.active &&
      current.role === 'tech-lead' &&
      isLanDevice(host.actorId, host.clientId) &&
      current.organizationId === scope.organizationId &&
      current.teamId === scope.teamId &&
      scope.projectId === `lan-${scope.organizationId}-${scope.teamId}`
    )
  }

  function record(
    scope: TeamProjectScope,
    host: ProjectPrincipal,
    input: Request,
    onFirstDecision?: (saved: LanOverlapDecision) => void
  ): LanOverlapDecision | null {
    if (!authorized(scope, host)) {
      return null
    }
    const { projectId } = scope
    const { warningId, taskIds, revision, decision } = input
    const json = JSON.stringify(taskIds)
    const rows = tasks.all(projectId, projectId, json) as JournalRow[]
    if (
      rows.length !== taskIds.length ||
      rows.some((row) => !taskIds.includes(readRow(row, projectId).event.taskId!))
    ) {
      return null
    }
    const prior = latest.get(projectId, warningId)
    const previous = prior && decode(prior)
    if (previous) {
      if (previous.operatorId !== host.clientId || JSON.stringify(previous.taskIds) !== json) {
        return null
      }
      if (previous.revision === revision + 1 && previous.decision === decision) {
        return previous
      }
    }
    if ((previous?.revision ?? 0) !== revision || !allows(previous, decision)) {
      return null
    }
    const saved = decode(
      append.get(projectId, warningId, revision + 1, decision, host.clientId, Date.now(), json)!
    )
    if (!previous) {
      onFirstDecision?.(saved)
    }
    return saved
  }

  return {
    recordLanOverlap(
      scope: TeamProjectScope,
      host: ProjectPrincipal,
      input: Request,
      onFirstDecision?: (saved: LanOverlapDecision) => void
    ): LanOverlapDecision | null {
      const parsed = request.safeParse(input)
      if (!parsed.success) {
        return null
      }
      try {
        db.exec('BEGIN IMMEDIATE')
        try {
          const saved = record(scope, host, parsed.data, onFirstDecision)
          db.exec('COMMIT')
          return saved
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      } catch {
        return null
      }
    },
    readLanOverlapHistory(
      scope: TeamProjectScope,
      host: ProjectPrincipal
    ): LanOverlapHistory | undefined {
      try {
        if (!authorized(scope, host)) {
          return
        }
        const rows = history.all(scope.projectId, host.clientId, MAX_LAN_OVERLAP_DECISIONS + 1)
        return {
          projectId: scope.projectId,
          entries: rows.slice(0, MAX_LAN_OVERLAP_DECISIONS).map(decode),
          hasMore: rows.length > MAX_LAN_OVERLAP_DECISIONS
        }
      } catch {
        return undefined
      }
    }
  }
}
