import type { DatabaseSync } from 'node:sqlite'

type ProjectPrincipal = Readonly<{ actorId: string; clientId: string }>
type ProjectAccess = 'read' | 'publish' | 'revoked'
type StoredMembership = { access: ProjectAccess; revision: number }
export type ReadMembership = (
  projectId: string
) => (ProjectPrincipal & Readonly<{ projectId: string; canPublish: boolean }>) | undefined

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
  `)
  const find = database.prepare(`
    SELECT access, revision FROM team_project_memberships
    WHERE project_id = ? AND actor_id = ? AND client_id = ?
  `)
  const store = database.prepare(`
    INSERT INTO team_project_memberships (project_id, actor_id, client_id, access, revision)
    VALUES (?, ?, ?, ?, 1)
    ON CONFLICT (project_id, actor_id, client_id) DO UPDATE SET
      access = excluded.access, revision = team_project_memberships.revision + 1
    WHERE team_project_memberships.access <> excluded.access
  `)

  return {
    // Membership changes are available only to the trusted operator.
    set(projectId: string, { actorId, clientId }: ProjectPrincipal, access: ProjectAccess) {
      if (![projectId, actorId, clientId].every((id) => id && id.isWellFormed())) {
        throw new Error('Project membership requires project, actor and client identifiers')
      }
      store.run(projectId, actorId, clientId, access)
    },
    bind(
      projectId: string,
      { actorId, clientId }: ProjectPrincipal,
      isSessionCurrent?: () => boolean
    ): ReadMembership | null {
      if (lifetime.aborted) {
        return null
      }
      const initial = find.get(projectId, actorId, clientId) as StoredMembership | undefined
      if (!initial || initial.access === 'revoked') {
        return null
      }
      return (requested) => {
        if (lifetime.aborted || requested !== projectId || isSessionCurrent?.() === false) {
          return undefined
        }
        const current = find.get(projectId, actorId, clientId) as StoredMembership | undefined
        return current?.revision === initial.revision && current.access !== 'revoked'
          ? { projectId, actorId, clientId, canPublish: current.access === 'publish' }
          : undefined
      }
    }
  }
}
