import type { DatabaseSync } from 'node:sqlite'
import type {
  prepareOfflineTeamMembership,
  ProjectPrincipal,
  ReadMembership,
  TeamProjectScope,
  TeamRole,
  TeamScope
} from './offline-team-project-membership'
import { isLanDevice, prepareLanAccessHistory } from './lan-team/access-history'

type Authority = ReturnType<typeof prepareOfflineTeamMembership>

export function prepareTeamAccessAudit(db: DatabaseSync, grants: Authority) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_access_audit (
      sequence INTEGER PRIMARY KEY, org_id TEXT NOT NULL, team_id TEXT NOT NULL, project_id TEXT,
      actor_id TEXT, client_id TEXT, subject_actor TEXT NOT NULL, subject_client TEXT NOT NULL,
      action TEXT NOT NULL, granted_role TEXT, recorded_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS team_access_subject ON team_access_audit
      (org_id,team_id,project_id,subject_actor,subject_client,sequence);
    CREATE INDEX IF NOT EXISTS team_access_host ON team_access_audit
      (org_id,team_id,project_id,actor_id,client_id,sequence);
  `)
  const decision = db.prepare(`
    SELECT action,granted_role AS role FROM team_access_audit
    WHERE org_id=? AND team_id=? AND project_id=? AND subject_actor=? AND subject_client=?
    ORDER BY sequence DESC LIMIT 1
  `)
  function managed(scope: TeamProjectScope, subject: ProjectPrincipal, removing = false) {
    const last = decision.get(
      scope.organizationId,
      scope.teamId,
      scope.projectId,
      subject.actorId,
      subject.clientId
    )
    return (
      last?.action === 'admin_role' ||
      (last?.action === 'operator_role' && (!removing || last.role === null))
    )
  }
  function isOwner(scope: TeamProjectScope, host: ProjectPrincipal) {
    const owner = grants.describe(scope.projectId, host)
    return (
      isLanDevice(host.actorId, host.clientId) &&
      owner?.active &&
      owner.role === 'tech-lead' &&
      owner.organizationId === scope.organizationId &&
      owner.teamId === scope.teamId &&
      scope.projectId === `lan-${scope.organizationId}-${scope.teamId}`
    )
  }
  const write = db.prepare(`
    INSERT INTO team_access_audit (org_id,team_id,project_id,actor_id,client_id,subject_actor,subject_client,action,granted_role,recorded_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)
  `)
  const list = db.prepare(`
    SELECT sequence,org_id AS organizationId,team_id AS teamId,project_id AS projectId,
      actor_id AS actorId,client_id AS clientId,subject_actor AS subjectActorId,subject_client AS subjectClientId,
      action,granted_role AS grantedRole,recorded_at AS recordedAt
    FROM team_access_audit WHERE org_id=? AND team_id=? AND project_id=? AND sequence>? ORDER BY sequence LIMIT 100
  `)
  const assigned = db.prepare(`
    SELECT actor_id AS actorId, client_id AS clientId, role
    FROM team_project_roles WHERE project_id=? AND role IS NOT NULL
  `)
  const otherRole = db.prepare(`
    SELECT 1 FROM team_project_roles r JOIN team_project_scopes s USING(project_id)
    WHERE s.org_id=? AND s.team_id=? AND r.project_id<>? AND r.actor_id=? AND r.client_id=?
      AND r.role IS NOT NULL LIMIT 1
  `)
  const disabled = db.prepare(`
    SELECT 1 FROM team_members
    WHERE org_id=? AND team_id=? AND actor_id=? AND client_id=? AND active=0
  `)
  const operatorDecision = db.prepare(`
    SELECT action FROM team_access_audit
    WHERE org_id=? AND team_id=? AND subject_actor=? AND subject_client=? AND project_id IS NULL
    ORDER BY sequence DESC LIMIT 1
  `)
  function transaction<T>(apply: () => T) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = apply()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function assign(
    scope: TeamProjectScope,
    subject: ProjectPrincipal,
    role: TeamRole | null,
    admin?: ProjectPrincipal
  ) {
    grants.setProjectRole(scope, subject, role)
    write.run(
      scope.organizationId,
      scope.teamId,
      scope.projectId,
      admin?.actorId ?? null,
      admin?.clientId ?? null,
      subject.actorId,
      subject.clientId,
      admin ? 'admin_role' : 'operator_role',
      role,
      Date.now()
    )
  }

  return {
    setTeamMember(scope: TeamScope, subject: ProjectPrincipal, active: boolean) {
      transaction(() => {
        grants.setTeamMember(scope, subject, active)
        write.run(
          scope.organizationId,
          scope.teamId,
          null,
          null,
          null,
          subject.actorId,
          subject.clientId,
          active ? 'operator_activate' : 'operator_deactivate',
          null,
          Date.now()
        )
      })
    },
    setProjectRole(scope: TeamProjectScope, subject: ProjectPrincipal, role: TeamRole | null) {
      transaction(() => assign(scope, subject, role))
    },
    isProjectRoleManaged: managed,
    readLanAccessHistory: prepareLanAccessHistory(db, isOwner),
    // Only the local host operator uses this path. Member sessions cannot assign LAN roles.
    syncLanMembers(
      scope: TeamProjectScope,
      host: ProjectPrincipal,
      members: readonly (ProjectPrincipal & { role: Exclude<TeamRole, 'admin'> })[]
    ) {
      transaction(() => {
        if (!isOwner(scope, host)) {
          throw new Error('Invalid LAN host')
        }
        const wanted = new Map(members.map((member) => [member.clientId, member]))
        if (wanted.size !== members.length || wanted.has(host.clientId)) {
          throw new Error('Duplicate LAN member')
        }
        function hasOtherRole(subject: ProjectPrincipal) {
          return otherRole.get(
            scope.organizationId,
            scope.teamId,
            scope.projectId,
            subject.actorId,
            subject.clientId
          )
        }
        function apply(subject: ProjectPrincipal, role: Exclude<TeamRole, 'admin'> | null) {
          if (role !== null) {
            const key = [
              scope.organizationId,
              scope.teamId,
              subject.actorId,
              subject.clientId
            ] as const
            // A local re-pair must never undo a team-wide suspension or revive another project.
            if (
              disabled.get(...key) &&
              (hasOtherRole(subject) ||
                operatorDecision.get(...key)?.action === 'operator_deactivate')
            ) {
              throw new Error('Team membership disabled')
            }
            grants.setTeamMember(scope, subject, true)
          }
          grants.setProjectRole(scope, subject, role)
          if (role === null && !hasOtherRole(subject)) {
            grants.setTeamMember(scope, subject, false)
          }
          write.run(
            scope.organizationId,
            scope.teamId,
            scope.projectId,
            host.actorId,
            host.clientId,
            subject.actorId,
            subject.clientId,
            role === null ? 'host_revoke' : 'host_role',
            role,
            Date.now()
          )
        }
        // A crash can leave SQLite behind the already persisted local roster.
        for (const row of assigned.all(scope.projectId)) {
          if (row.actorId === host.actorId && row.clientId === host.clientId) {
            continue
          }
          if (typeof row.actorId !== 'string' || typeof row.clientId !== 'string') {
            throw new Error('Invalid LAN project role')
          }
          if (row.role === 'admin' || !isLanDevice(row.actorId, row.clientId)) {
            continue
          }
          const member = wanted.get(row.clientId)
          if (!member || member.actorId !== row.actorId) {
            const subject = { actorId: row.actorId, clientId: row.clientId }
            if (!managed(scope, subject, true)) {
              apply(subject, null)
            }
          }
        }
        for (const member of members) {
          const current = grants.describe(scope.projectId, member)
          if (
            current?.active === false ||
            current?.role === 'admin' ||
            !isLanDevice(member.actorId, member.clientId) ||
            (member.role !== 'member' && member.role !== 'reviewer' && member.role !== 'tech-lead')
          ) {
            throw new Error('Invalid LAN membership change')
          }
          // The pairing file can lag an administrator's project-level restriction.
          if ((!current?.active || current.role !== member.role) && !managed(scope, member)) {
            apply(member, member.role)
          }
        }
      })
    },
    setRole(
      read: ReadMembership,
      projectId: string,
      subject: ProjectPrincipal,
      role: TeamRole | null
    ) {
      return transaction(() => {
        const admin = read(projectId)
        if (
          admin?.role !== 'admin' ||
          !admin.organizationId ||
          !admin.teamId ||
          role === 'admin' ||
          admin.actorId === subject.actorId ||
          grants.describe(projectId, subject)?.role === 'admin'
        ) {
          return false
        }
        assign(
          { organizationId: admin.organizationId, teamId: admin.teamId, projectId },
          subject,
          role,
          admin
        )
        return true
      })
    },
    read(member: ReturnType<ReadMembership>, after: number) {
      if (
        member?.role !== 'admin' ||
        !member.organizationId ||
        !member.teamId ||
        !Number.isSafeInteger(after) ||
        after < 0
      ) {
        return null
      }
      return list.all(member.organizationId, member.teamId, member.projectId, after)
    }
  }
}
