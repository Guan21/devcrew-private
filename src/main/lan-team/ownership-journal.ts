import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  MAX_LAN_ASSIGNMENTS,
  MAX_LAN_OWNER_HISTORY,
  lanOwnershipState,
  ownerTaskId,
  ownerDevice,
  setOwner,
  type LanOwnerHistory,
  type LanOwnerCommand
} from '../../shared/lan-ownership'
import type {
  prepareOfflineTeamMembership,
  ProjectPrincipal,
  TeamProjectScope,
  TeamMemberDescription
} from '../offline-team-project-membership'
import { readRow, type JournalRow } from '../offline-team-project-projection'
import { isLanDevice } from './access-history'

const positive = z.number().int().positive()
const event = z
  .object({
    revision: positive,
    taskId: ownerTaskId,
    deviceId: ownerDevice.nullable(),
    previousDeviceId: ownerDevice.nullable(),
    operatorId: ownerDevice.nullable(),
    action: z.enum(['assign', 'transfer', 'claim', 'release', 'retire']),
    recordedAt: positive.max(8640000000000000)
  })
  .refine(
    (row) =>
      (row.operatorId === null) === (row.action === 'retire') &&
      (row.deviceId === null) === (row.action === 'retire' || row.action === 'release') &&
      (row.previousDeviceId === null) === (row.action === 'assign' || row.action === 'claim') &&
      row.deviceId !== row.previousDeviceId &&
      (row.action !== 'claim' || row.operatorId === row.deviceId)
  )
const held = z.strictObject({
  taskId: ownerTaskId,
  deviceId: ownerDevice,
  revision: positive,
  teamRevision: positive,
  projectRevision: positive,
  stale: z.number().int()
})
type Holder = z.infer<typeof held>
type Action = LanOwnerHistory['entries'][number]['action']

function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function fingerprint(rows: Holder[]) {
  return digest(
    rows.map((r) => [r.taskId, r.deviceId, r.revision, r.teamRevision, r.projectRevision])
  )
}

export function prepareLanOwnershipJournal(
  db: DatabaseSync,
  grants: ReturnType<typeof prepareOfflineTeamMembership>
) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS lan_owner_events(
    project_id TEXT NOT NULL REFERENCES team_project_scopes(project_id),revision INTEGER NOT NULL CHECK(revision>0),
    host_id TEXT NOT NULL,task_id TEXT NOT NULL,device_id TEXT,previous_device TEXT,operator_id TEXT,
    action TEXT NOT NULL CHECK(action IN ('assign','transfer','claim','release','retire')),
    recorded_at INTEGER NOT NULL,team_revision INTEGER,project_revision INTEGER,request_digest TEXT,
    state_digest TEXT NOT NULL,PRIMARY KEY(project_id,revision)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS lan_task_owners(
    project_id TEXT NOT NULL, task_id TEXT NOT NULL,revision INTEGER NOT NULL,
    PRIMARY KEY(project_id,task_id),FOREIGN KEY(project_id,revision) REFERENCES lan_owner_events(project_id,revision)
  ) STRICT;
 `)
  const history = db.prepare(`SELECT revision, host_id,task_id AS taskId,device_id AS deviceId,
  previous_device AS previousDeviceId, operator_id AS operatorId, action, recorded_at AS recordedAt,
  state_digest, request_digest FROM lan_owner_events WHERE project_id=? ORDER BY revision DESC LIMIT ?`)
  // Match the original grant rather than inferring access from a reconnect or a later regrant.
  const active = db.prepare(`SELECT o.task_id AS taskId,o.revision,e.device_id AS deviceId,
  e.team_revision AS teamRevision,e.project_revision AS projectRevision,
  CASE WHEN m.active=1 AND m.revision=e.team_revision AND r.revision=e.project_revision
    AND r.role IN ('tech-lead','member') THEN 0 ELSE 1 END AS stale
  FROM lan_task_owners o
  LEFT JOIN lan_owner_events e ON e.project_id=o.project_id AND e.task_id=o.task_id AND e.revision=o.revision AND e.host_id=?
  LEFT JOIN team_members m ON m.org_id=? AND m.team_id=? AND m.client_id=e.device_id AND m.actor_id='node-'||e.device_id
  LEFT JOIN team_project_roles r ON r.project_id=o.project_id AND r.actor_id=m.actor_id AND r.client_id=m.client_id
  WHERE o.project_id=? ORDER BY o.revision LIMIT ?`)
  const append = db.prepare(`INSERT INTO lan_owner_events
  (project_id,revision,host_id,task_id,device_id,previous_device,operator_id,action,recorded_at,
   team_revision,project_revision,request_digest,state_digest) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
  const remove = db.prepare('DELETE FROM lan_task_owners WHERE project_id=? AND task_id=?')
  const add = db.prepare('INSERT INTO lan_task_owners(project_id,task_id,revision) VALUES (?,?,?)')
  const evidence =
    db.prepare(`SELECT sequence,actor_id,request_id,request_json,event_json FROM team_project_events
  WHERE project_id=? AND json_extract(event_json,'$.taskId')=? ORDER BY sequence DESC LIMIT 1`)

  function publisher(scope: TeamProjectScope, who: ProjectPrincipal) {
    const grant = grants.describe(scope.projectId, who)
    return grant?.active &&
      (grant.role === 'member' || grant.role === 'tech-lead') &&
      isLanDevice(who.actorId, who.clientId) &&
      grant.teamId === scope.teamId &&
      grant.organizationId === scope.organizationId &&
      scope.projectId === `lan-${scope.organizationId}-${scope.teamId}`
      ? grant
      : null
  }
  function recent(projectId: string, hostId: string, limit: number) {
    const rows = history.all(projectId, limit)
    return rows.map((row, i) => {
      const current = event.parse(row)
      if (row.host_id !== hostId || current.revision !== Number(rows[0].revision) - i) {
        throw new Error('Invalid ownership history')
      }
      return { entry: current, request: row.request_digest, hash: row.state_digest }
    })
  }

  function update(
    scope: TeamProjectScope,
    host: ProjectPrincipal,
    actor: ProjectPrincipal,
    input?: LanOwnerCommand
  ) {
    const { projectId } = scope
    if (publisher(scope, host)?.role !== 'tech-lead') {
      return null
    }
    const last = recent(projectId, host.clientId, 1)[0]
    let revision = last?.entry.revision ?? 0
    let owners = active
      .all(host.clientId, scope.organizationId, scope.teamId, projectId, MAX_LAN_ASSIGNMENTS + 1)
      .map((row) => held.parse(row))
    if (
      owners.length > MAX_LAN_ASSIGNMENTS ||
      (last ? last.hash !== fingerprint(owners) : owners.length > 0)
    ) {
      return null
    }

    function record(
      taskId: string,
      action: Action,
      previous: string | null,
      target: TeamMemberDescription | null,
      request: string | null
    ) {
      revision++
      if (previous) {
        if (remove.run(projectId, taskId).changes !== 1) {
          throw new Error('Owner not found')
        }
        owners = owners.filter((row) => row.taskId !== taskId)
      }
      if (target) {
        owners.push({
          taskId,
          revision,
          deviceId: target.clientId,
          teamRevision: target.teamRevision,
          projectRevision: target.projectRevision,
          stale: 0
        })
      }
      append.run(
        projectId,
        revision,
        host.clientId,
        taskId,
        target?.clientId ?? null,
        previous,
        action === 'retire' ? null : actor.clientId,
        action,
        Date.now(),
        target?.teamRevision ?? null,
        target?.projectRevision ?? null,
        request,
        fingerprint(owners)
      )
      if (target) {
        add.run(projectId, taskId, revision)
      }
    }
    for (const row of owners) {
      if (row.stale) {
        record(row.taskId, 'retire', row.deviceId, null, null)
      }
    }
    const view = () =>
      lanOwnershipState.parse({
        revision,
        assignments: owners.map(({ taskId, deviceId, revision }) => ({
          taskId,
          deviceId,
          revision
        }))
      })
    if (!input) {
      return view()
    }
    const caller = publisher(scope, actor)
    if (!caller || input.revision < revision - 1) {
      return null
    }
    const { taskId, deviceId } = input
    const row = evidence.get(projectId, taskId) as JournalRow | undefined
    if (!row || readRow(row, projectId).event.taskId !== taskId) {
      return null
    }
    const target = deviceId
      ? publisher(scope, { actorId: `node-${deviceId}`, clientId: deviceId })
      : null
    if (deviceId && !target) {
      return null
    }
    const previous = owners.find((r) => r.taskId === taskId)?.deviceId ?? null
    const request = digest([input, actor.clientId, caller.teamRevision, caller.projectRevision])
    if (
      revision === input.revision + 1 &&
      last?.request === request &&
      last.entry.revision === revision &&
      previous === deviceId
    ) {
      return view()
    }
    if (
      input.revision !== revision ||
      deviceId === previous ||
      (!previous && owners.length >= MAX_LAN_ASSIGNMENTS)
    ) {
      return null
    }
    const isHost = actor.clientId === host.clientId
    if (
      !isHost &&
      (previous ? previous !== actor.clientId || deviceId !== null : deviceId !== actor.clientId)
    ) {
      return null
    }
    const action = !deviceId ? 'release' : previous ? 'transfer' : isHost ? 'assign' : 'claim'
    record(taskId, action, previous, target, request)
    return view()
  }
  function transaction<T>(writing: boolean, run: () => T) {
    try {
      db.exec(writing ? 'BEGIN IMMEDIATE' : 'BEGIN')
      try {
        const result = run()
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } catch {
      return null
    }
  }
  return {
    readLanOwnership: (scope: TeamProjectScope, host: ProjectPrincipal) =>
      transaction(false, () => update(scope, host, host)) ?? undefined,
    recordLanOwner(
      scope: TeamProjectScope,
      host: ProjectPrincipal,
      actor: ProjectPrincipal,
      input: LanOwnerCommand
    ) {
      const parsed = setOwner.safeParse(input)
      if (!parsed.success || parsed.data.teamId !== scope.teamId) {
        return null
      }
      return transaction(true, () => update(scope, host, actor, parsed.data))
    },
    readLanOwnerHistory(
      scope: TeamProjectScope,
      host: ProjectPrincipal
    ): LanOwnerHistory | undefined {
      try {
        if (publisher(scope, host)?.role !== 'tech-lead') {
          return
        }
        const entries = recent(scope.projectId, host.clientId, MAX_LAN_OWNER_HISTORY + 1).map(
          (row) => row.entry
        )
        return {
          projectId: scope.projectId,
          entries: entries.slice(0, MAX_LAN_OWNER_HISTORY),
          hasMore: entries.length > MAX_LAN_OWNER_HISTORY
        }
      } catch {
        return undefined
      }
    }
  }
}
