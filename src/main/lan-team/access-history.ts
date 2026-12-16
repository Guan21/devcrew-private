import type { DatabaseSync } from 'node:sqlite'
import type { ProjectPrincipal, TeamProjectScope } from '../offline-team-project-membership'
import { MAX_LAN_ACCESS_ENTRIES, type LanAccessHistory } from '../../shared/lan-team'

export function isLanDevice(actorId: string, clientId: string) {
  return actorId === `node-${clientId}` && /^[0-9a-f]{24}$/.test(clientId)
}

// This local/operator query is deliberately absent from the authenticated client API.
export function prepareLanAccessHistory(
  db: DatabaseSync,
  isOwner: (scope: TeamProjectScope, host: ProjectPrincipal) => boolean | undefined
) {
  const history = db.prepare(`
    SELECT sequence, subject_actor AS subject,subject_client AS device,action,granted_role AS role,recorded_at AS time
    FROM team_access_audit WHERE org_id=? AND team_id=? AND project_id=? AND actor_id=? AND client_id=?
      AND action IN ('host_role','host_revoke') ORDER BY sequence DESC LIMIT ?
  `)
  return function readLanAccessHistory(
    scope: TeamProjectScope,
    host: ProjectPrincipal
  ): LanAccessHistory | undefined {
    if (!isOwner(scope, host)) {
      return
    }
    const rows = history.all(
      scope.organizationId,
      scope.teamId,
      scope.projectId,
      host.actorId,
      host.clientId,
      MAX_LAN_ACCESS_ENTRIES + 1
    )
    const entries: LanAccessHistory['entries'] = []
    for (const { sequence, device, subject, role, time, action } of rows.slice(
      0,
      MAX_LAN_ACCESS_ENTRIES
    )) {
      if (
        typeof sequence !== 'number' ||
        !Number.isSafeInteger(sequence) ||
        sequence < 1 ||
        typeof device !== 'string' ||
        typeof subject !== 'string' ||
        !isLanDevice(subject, device) ||
        device === host.clientId ||
        typeof time !== 'number' ||
        !Number.isSafeInteger(time) ||
        time <= 0 ||
        time > 8640000000000000 ||
        (role !== null && role !== 'member' && role !== 'reviewer' && role !== 'tech-lead') ||
        (action === 'host_revoke') !== (role === null)
      ) {
        return
      }
      entries.push({
        sequence,
        deviceId: device,
        operatorId: host.clientId,
        role,
        recordedAt: time
      })
    }
    return { projectId: scope.projectId, entries, hasMore: rows.length > MAX_LAN_ACCESS_ENTRIES }
  }
}
