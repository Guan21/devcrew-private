import type { DatabaseSync } from 'node:sqlite'
import type {
  prepareOfflineTeamMembership,
  ProjectPrincipal,
  ReadMembership,
  TeamProjectScope,
  TeamRole,
  TeamScope
} from './offline-team-project-membership'

type Authority = ReturnType<typeof prepareOfflineTeamMembership>

export function prepareTeamAccessAudit(db: DatabaseSync, grants: Authority) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS team_access_audit (
      sequence INTEGER PRIMARY KEY, org_id TEXT NOT NULL, team_id TEXT NOT NULL, project_id TEXT,
      actor_id TEXT, client_id TEXT, subject_actor TEXT NOT NULL, subject_client TEXT NOT NULL,
      action TEXT NOT NULL, granted_role TEXT, recorded_at INTEGER NOT NULL
    ) STRICT
  `)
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
    // Only the local host operator uses this path. Member sessions cannot assign LAN roles.
    setLanMember(
      scope: TeamProjectScope,
      host: ProjectPrincipal,
      subject: ProjectPrincipal,
      role: Exclude<TeamRole, 'admin'> | null
    ) {
      transaction(() => {
        const owner = grants.describe(scope.projectId, host)
        const current = grants.describe(scope.projectId, subject)
        if (
          !owner?.active ||
          owner.role !== 'tech-lead' ||
          owner.organizationId !== scope.organizationId ||
          owner.teamId !== scope.teamId ||
          host.actorId === subject.actorId ||
          host.clientId === subject.clientId ||
          current?.role === 'admin' ||
          (role !== null && role !== 'member' && role !== 'reviewer' && role !== 'tech-lead')
        ) {
          throw new Error('Invalid LAN membership change')
        }
        if (current?.active && current.role === role) {
          return
        }
        if (role !== null) {
          grants.setTeamMember(scope, subject, true)
        }
        grants.setProjectRole(scope, subject, role)
        if (role === null) {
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
