import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  MAX_LAN_DEPENDENCIES,
  MAX_LAN_DEPENDENCY_HISTORY,
  lanDependencyState,
  setDependency,
  type LanDependencyCommand,
  type LanDependencyHistory,
  type LanDependencyState
} from '../../shared/lan-collaboration'
import type {
  prepareOfflineTeamMembership,
  ProjectPrincipal,
  TeamProjectScope
} from '../offline-team-project-membership'
import { readRow, type JournalRow } from '../offline-team-project-projection'
import { isLanDevice } from './access-history'

const entry = z
  .strictObject({
    revision: z.number().int().positive(),
    taskId: setDependency.shape.taskId,
    dependsOn: setDependency.shape.dependsOn,
    action: setDependency.shape.action,
    recordedAt: z.number().int().positive().max(8640000000000000),
    operatorId: z.string().regex(/^[0-9a-f]{24}$/)
  })
  .refine((row) => row.taskId !== row.dependsOn)

function fingerprint(state: LanDependencyState) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex')
}

// The host API is intentionally absent from authenticated project clients.
export function prepareLanDependencyJournal(
  db: DatabaseSync,
  grants: ReturnType<typeof prepareOfflineTeamMembership>
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lan_dependency_events(
      project_id TEXT NOT NULL REFERENCES team_project_scopes(project_id),
      revision INTEGER NOT NULL CHECK(revision>0), task_id TEXT NOT NULL, depends_on TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('link','unlink')), operator_id TEXT NOT NULL,
      recorded_at INTEGER NOT NULL, state_digest TEXT NOT NULL, PRIMARY KEY(project_id,revision), CHECK(task_id<>depends_on)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS lan_dependency_edge ON lan_dependency_events(project_id,task_id,depends_on,revision);
    CREATE TABLE IF NOT EXISTS lan_dependency_links(
      project_id TEXT NOT NULL, revision INTEGER NOT NULL,
      PRIMARY KEY(project_id,revision),
      FOREIGN KEY(project_id,revision) REFERENCES lan_dependency_events(project_id,revision)
    ) STRICT;
  `)
  const history = db.prepare(`SELECT revision,task_id AS taskId,depends_on AS dependsOn,action,
    operator_id AS operatorId,recorded_at AS recordedAt FROM lan_dependency_events
    WHERE project_id=? ORDER BY revision DESC LIMIT ?`)
  const digest = db.prepare(
    'SELECT state_digest FROM lan_dependency_events WHERE project_id=? AND revision=?'
  )
  const active =
    db.prepare(`SELECT e.task_id AS taskId,e.depends_on AS dependsOn FROM lan_dependency_links l
    LEFT JOIN lan_dependency_events e ON e.project_id=l.project_id AND e.revision=l.revision AND e.action='link'
    AND e.operator_id=? WHERE l.project_id=? ORDER BY l.revision LIMIT ?`)
  const task =
    db.prepare(`SELECT sequence,actor_id,request_id,request_json,event_json FROM team_project_events
    WHERE project_id=? AND json_extract(event_json,'$.taskId')=? ORDER BY sequence DESC LIMIT 1`)
  const append = db.prepare(`INSERT INTO lan_dependency_events
    (project_id,revision,task_id,depends_on,action,operator_id,recorded_at,state_digest) VALUES(?,?,?,?,?,?,?,?)`)
  const add = db.prepare('INSERT INTO lan_dependency_links(project_id,revision) VALUES(?,?)')
  const remove = db.prepare(`DELETE FROM lan_dependency_links WHERE project_id=? AND revision=(
    SELECT revision FROM lan_dependency_events WHERE project_id=? AND task_id=? AND depends_on=?
    AND action='link' ORDER BY revision DESC LIMIT 1)`)

  function authorized(scope: TeamProjectScope, host: ProjectPrincipal) {
    const current = grants.describe(scope.projectId, host)
    return (
      current?.active &&
      current.role === 'tech-lead' &&
      isLanDevice(host.actorId, host.clientId) &&
      current.teamId === scope.teamId &&
      current.organizationId === scope.organizationId &&
      scope.projectId === `lan-${scope.organizationId}-${scope.teamId}`
    )
  }

  function recent(projectId: string, operatorId: string, limit: number) {
    const entries = history.all(projectId, limit).map((row) => entry.parse(row))
    if (
      entries.some(
        (row, i) => row.operatorId !== operatorId || row.revision !== entries[0].revision - i
      )
    ) {
      throw new Error('Invalid dependency history')
    }
    return entries
  }

  function read(scope: TeamProjectScope, host: ProjectPrincipal, input?: LanDependencyCommand) {
    if (!authorized(scope, host)) {
      return null
    }
    const { projectId } = scope
    const latest = recent(projectId, host.clientId, 1)[0]
    const state = lanDependencyState.parse({
      revision: latest?.revision ?? 0,
      links: active.all(host.clientId, projectId, MAX_LAN_DEPENDENCIES + 1)
    })
    // A partial restore must not silently drop the prerequisites of an active task.
    if (latest && digest.get(projectId, latest.revision)?.state_digest !== fingerprint(state)) {
      return null
    }
    if (!input) {
      return state
    }
    const { taskId, dependsOn, revision, action } = input
    for (const id of [taskId, dependsOn]) {
      const row = task.get(projectId, id) as JournalRow | undefined
      if (!row || readRow(row, projectId).event.taskId !== id) {
        return null
      }
    }
    const remaining = state.links.filter(
      (link) => link.taskId !== taskId || link.dependsOn !== dependsOn
    )
    const linked = remaining.length !== state.links.length
    if (
      latest?.revision === revision + 1 &&
      latest.action === action &&
      latest.taskId === taskId &&
      latest.dependsOn === dependsOn &&
      linked === (action === 'link')
    ) {
      return state
    }
    if (state.revision !== revision || linked === (action === 'link')) {
      return null
    }
    const links = action === 'link' ? [...remaining, { taskId, dependsOn }] : remaining
    const next = lanDependencyState.parse({ revision: revision + 1, links })
    append.run(
      projectId,
      next.revision,
      taskId,
      dependsOn,
      action,
      host.clientId,
      Date.now(),
      fingerprint(next)
    )
    const result =
      action === 'link'
        ? add.run(projectId, next.revision)
        : remove.run(projectId, projectId, taskId, dependsOn)
    if (result.changes !== 1) {
      throw new Error('Dependency update failed')
    }
    return next
  }

  function transaction(
    scope: TeamProjectScope,
    host: ProjectPrincipal,
    input?: LanDependencyCommand
  ) {
    try {
      db.exec(input ? 'BEGIN IMMEDIATE' : 'BEGIN')
      try {
        const state = read(scope, host, input)
        db.exec('COMMIT')
        return state
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } catch {
      return null
    }
  }
  return {
    readLanDependencies(
      scope: TeamProjectScope,
      host: ProjectPrincipal
    ): LanDependencyState | undefined {
      return transaction(scope, host) ?? undefined
    },
    recordLanDependency(
      scope: TeamProjectScope,
      host: ProjectPrincipal,
      input: LanDependencyCommand
    ): LanDependencyState | null {
      const parsed = setDependency.safeParse(input)
      if (!parsed.success || parsed.data.teamId !== scope.teamId) {
        return null
      }
      return transaction(scope, host, parsed.data)
    },
    readLanDependencyHistory(
      scope: TeamProjectScope,
      host: ProjectPrincipal
    ): LanDependencyHistory | undefined {
      try {
        if (!authorized(scope, host)) {
          return
        }
        const rows = recent(scope.projectId, host.clientId, MAX_LAN_DEPENDENCY_HISTORY + 1)
        return {
          projectId: scope.projectId,
          entries: rows.slice(0, MAX_LAN_DEPENDENCY_HISTORY),
          hasMore: rows.length > MAX_LAN_DEPENDENCY_HISTORY
        }
      } catch {
        return undefined
      }
    }
  }
}
