import type { DatabaseSync } from 'node:sqlite'

export type ProjectPrincipal = Readonly<{ actorId: string; clientId: string }>
export type TeamScope = Readonly<{ organizationId: string; teamId: string }>
export type TeamProjectScope = TeamScope & Readonly<{ projectId: string }>
const teamRoles = ['member', 'reviewer', 'tech-lead', 'admin'] as const
export type TeamRole = (typeof teamRoles)[number]
export type TeamMemberDescription = TeamProjectScope &
  ProjectPrincipal &
  Readonly<{
    role: TeamRole
    active: boolean
    lastSeenAt: number | null
    teamRevision: number
    projectRevision: number
  }>
type ProjectAccess = 'read' | 'publish' | 'revoked'
type Grant = ProjectPrincipal &
  Readonly<{
    projectId: string
    canPublish: boolean
    organizationId?: string
    teamId?: string
    role?: TeamRole
  }>
export type ReadMembership = (projectId: string) => Grant | undefined

function valid(...ids: string[]) {
  return ids.every(
    (id) =>
      typeof id === 'string' && id.length > 0 && id.isWellFormed() && !/[\s\p{Cc}\p{Cf}]/u.test(id)
  )
}

export function prepareOfflineTeamMembership(database: DatabaseSync, lifetime: AbortSignal) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS team_project_memberships (
      project_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      access TEXT NOT NULL CHECK (access IN ('read', 'publish', 'revoked')),
      revision INTEGER NOT NULL,
      PRIMARY KEY (project_id, actor_id, client_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS team_members (
      org_id TEXT NOT NULL, team_id TEXT NOT NULL,
      actor_id TEXT NOT NULL, client_id TEXT NOT NULL,
      active INTEGER NOT NULL CHECK(active IN (0,1)),
      revision INTEGER NOT NULL,
      PRIMARY KEY (org_id, team_id, actor_id, client_id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS team_project_scopes (
      project_id TEXT PRIMARY KEY, org_id TEXT NOT NULL, team_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS team_project_roles (
      project_id TEXT NOT NULL REFERENCES team_project_scopes(project_id),
      actor_id TEXT NOT NULL, client_id TEXT NOT NULL,
      role TEXT CHECK(role IN ('member','reviewer','tech-lead','admin')),
      revision INTEGER NOT NULL, last_seen_at INTEGER,
      PRIMARY KEY (project_id, actor_id, client_id)
    ) STRICT;
  `)
  const findOwner = database.prepare(
    'SELECT org_id, team_id FROM team_project_scopes WHERE project_id=?'
  )
  const addOwner = database.prepare(
    'INSERT INTO team_project_scopes(project_id,org_id,team_id) VALUES(?,?,?)'
  )
  const existing = database.prepare(
    'SELECT 1 FROM team_project_memberships WHERE project_id=? LIMIT 1'
  )
  const eventTable = database.prepare(
    "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_project_events'"
  )
  const legacy = database.prepare(`
    SELECT access,revision FROM team_project_memberships
    WHERE project_id=? AND actor_id=? AND client_id=? AND access<>'revoked'
      AND NOT EXISTS (SELECT 1 FROM team_project_scopes WHERE project_id=team_project_memberships.project_id)
  `)
  const store = database.prepare(`
    INSERT INTO team_project_memberships (project_id, actor_id, client_id, access, revision)
    VALUES (?, ?, ?, ?, 1)
    ON CONFLICT (project_id, actor_id, client_id) DO UPDATE SET
      access = excluded.access, revision = team_project_memberships.revision + 1
    WHERE team_project_memberships.access <> excluded.access
  `)
  const member = database.prepare(`
    SELECT active FROM team_members WHERE org_id=? AND team_id=? AND actor_id=? AND client_id=?
  `)
  const setMember = database.prepare(`
    INSERT INTO team_members (org_id,team_id,actor_id,client_id,active,revision) VALUES(?,?,?,?,?,1)
    ON CONFLICT (org_id,team_id,actor_id,client_id) DO UPDATE SET
      active=excluded.active, revision=team_members.revision+1
    WHERE team_members.active<>excluded.active
  `)
  const setRole = database.prepare(`
    INSERT INTO team_project_roles (project_id,actor_id,client_id,role,revision) VALUES(?,?,?,?,1)
    ON CONFLICT (project_id,actor_id,client_id) DO UPDATE SET
      role=excluded.role, revision=team_project_roles.revision+1
    WHERE team_project_roles.role IS NOT excluded.role
  `)
  const roleInfo = database.prepare(`
    SELECT s.org_id AS organizationId, s.team_id AS teamId, m.active,
      m.revision AS teamRevision, r.revision AS projectRevision, r.role, r.last_seen_at AS lastSeenAt
    FROM team_project_scopes s JOIN team_project_roles r USING (project_id)
    JOIN team_members m ON m.org_id=s.org_id AND m.team_id=s.team_id
      AND m.actor_id=r.actor_id AND m.client_id=r.client_id
    WHERE s.project_id=? AND r.actor_id=? AND r.client_id=? AND r.role IS NOT NULL
  `)
  const touch = database.prepare(`
    UPDATE team_project_roles SET last_seen_at=max(coalesce(last_seen_at,0),?)
    WHERE project_id=? AND actor_id=? AND client_id=?
  `)

  // A trusted operator may include the change and its audit in one outer transaction.
  function atomic<T>(operation: () => T): T {
    database.exec('SAVEPOINT team_membership_update')
    try {
      const result = operation()
      database.exec('RELEASE team_membership_update')
      return result
    } catch (error) {
      database.exec('ROLLBACK TO team_membership_update; RELEASE team_membership_update')
      throw error
    }
  }
  function describe(
    projectId: string,
    { actorId, clientId }: ProjectPrincipal
  ): TeamMemberDescription | null {
    if (lifetime.aborted || !valid(projectId, actorId, clientId)) {
      return null
    }
    const row = roleInfo.get(projectId, actorId, clientId)
    if (!row) {
      return null
    }
    return {
      projectId,
      actorId,
      clientId,
      organizationId: row.organizationId as string,
      teamId: row.teamId as string,
      active: row.active === 1,
      role: row.role as TeamRole,
      lastSeenAt: row.lastSeenAt as number | null,
      teamRevision: row.teamRevision as number,
      projectRevision: row.projectRevision as number
    }
  }
  return {
    isScoped: (projectId: string) =>
      !lifetime.aborted && valid(projectId) && !!findOwner.get(projectId),
    describe,
    // Membership changes are available only to the trusted operator.
    set(projectId: string, { actorId, clientId }: ProjectPrincipal, access: ProjectAccess) {
      if (
        lifetime.aborted ||
        !valid(projectId, actorId, clientId) ||
        !['read', 'publish', 'revoked'].includes(access)
      ) {
        throw new Error('Invalid project membership')
      }
      atomic(() => {
        if (findOwner.get(projectId)) {
          throw new Error('Team project requires scoped membership')
        }
        store.run(projectId, actorId, clientId, access)
      })
    },
    setTeamMember(
      { organizationId, teamId }: TeamScope,
      { actorId, clientId }: ProjectPrincipal,
      active: boolean
    ) {
      if (
        lifetime.aborted ||
        !valid(organizationId, teamId, actorId, clientId) ||
        typeof active !== 'boolean'
      ) {
        throw new Error('Invalid team membership')
      }
      setMember.run(organizationId, teamId, actorId, clientId, Number(active))
    },
    setProjectRole(
      { organizationId, teamId, projectId }: TeamProjectScope,
      { actorId, clientId }: ProjectPrincipal,
      role: TeamRole | null
    ) {
      if (
        lifetime.aborted ||
        !valid(organizationId, teamId, projectId, actorId, clientId) ||
        (role !== null && !teamRoles.includes(role))
      ) {
        throw new Error('Invalid project role')
      }
      atomic(() => {
        const owner = findOwner.get(projectId)
        if (owner && (owner.org_id !== organizationId || owner.team_id !== teamId)) {
          throw new Error('Project scope mismatch')
        }
        if (role !== null && member.get(organizationId, teamId, actorId, clientId)?.active !== 1) {
          throw new Error('Active team membership required')
        }
        if (!owner) {
          if (role === null) {
            return
          }
          if (
            existing.get(projectId) ||
            (eventTable.get() &&
              database
                .prepare('SELECT 1 FROM team_project_events WHERE project_id=? LIMIT 1')
                .get(projectId))
          ) {
            throw new Error('Cannot claim a legacy project')
          }
          addOwner.run(projectId, organizationId, teamId)
        }
        // A tombstone keeps the revision monotonic when a removed role is granted again.
        setRole.run(projectId, actorId, clientId, role)
      })
    },
    bind(
      projectId: string,
      { actorId, clientId }: ProjectPrincipal,
      isSessionCurrent?: () => boolean,
      expected?: TeamMemberDescription | null
    ): ReadMembership | null {
      if (
        lifetime.aborted ||
        !valid(projectId, actorId, clientId) ||
        isSessionCurrent?.() === false
      ) {
        return null
      }
      const principal = { actorId, clientId }
      const initial = atomic(() => {
        const info = describe(projectId, principal)
        if (
          expected !== undefined &&
          (expected?.teamRevision !== info?.teamRevision ||
            expected?.projectRevision !== info?.projectRevision ||
            expected?.organizationId !== info?.organizationId ||
            expected?.teamId !== info?.teamId ||
            expected?.role !== info?.role)
        ) {
          return false
        }
        if (info?.active) {
          touch.run(Date.now(), projectId, actorId, clientId)
        }
        return info
      })
      if (initial === false || (initial && !initial.active)) {
        return null
      }
      const prior = initial ? undefined : legacy.get(projectId, actorId, clientId)
      if (!initial && !prior) {
        return null
      }
      return (requested) => {
        if (lifetime.aborted || requested !== projectId || isSessionCurrent?.() === false) {
          return undefined
        }
        if (!initial) {
          const current = legacy.get(projectId, actorId, clientId)
          return current && current.revision === prior?.revision
            ? { projectId, actorId, clientId, canPublish: current.access === 'publish' }
            : undefined
        }
        const current = describe(projectId, principal)
        if (
          !current?.active ||
          current.teamRevision !== initial.teamRevision ||
          current.projectRevision !== initial.projectRevision ||
          current.role !== initial.role ||
          current.organizationId !== initial.organizationId ||
          current.teamId !== initial.teamId
        ) {
          return undefined
        }
        const { organizationId, teamId, role } = current
        return { projectId, actorId, clientId, organizationId, teamId, role, canPublish: true }
      }
    }
  }
}
