import { randomBytes } from 'node:crypto'
import { startOfflineTeamProjectHttpHost } from './offline-team-project-http-host'
import type {
  OfflineTeamProjectClient,
  openOfflineTeamProjectJournal
} from './offline-team-project-journal'

const sessionLifetimeMs = 15 * 60 * 1000

type Session = {
  projectId: string
  expiresAt: number
  client: OfflineTeamProjectClient
}

/** Local operators may issue sessions for existing grants. No issuance route is exposed. */
export async function startOfflineTeamProjectSessionHost(
  journal: ReturnType<typeof openOfflineTeamProjectJournal>
) {
  const sessions = new Map<string, Session>()
  let closed = false

  function activeSession(token: string): Session | undefined {
    const session = sessions.get(token)
    if (session && session.expiresAt <= performance.now()) {
      sessions.delete(token)
      return undefined
    }
    return session
  }

  const host = await startOfflineTeamProjectHttpHost((request, projectId) => {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1]
    const session = bearer && activeSession(bearer)
    if (!session) {
      return undefined
    }
    return session.projectId === projectId ? session.client : null
  })

  return {
    origin: host.origin,
    issue(
      projectId: string,
      principal: Parameters<typeof journal.connectMember>[1]
    ): { token: string; revoke: () => void } | null {
      if (closed) {
        return null
      }
      const now = performance.now()
      for (const [token, session] of sessions) {
        if (session.expiresAt <= now) {
          sessions.delete(token)
        }
      }
      const token = randomBytes(32).toString('base64url')
      const expiresAt = now + sessionLifetimeMs
      const client = journal.connectMember(
        projectId,
        principal,
        () => activeSession(token) !== undefined
      )
      if (!client) {
        return null
      }
      sessions.set(token, { projectId, expiresAt, client })
      return { token, revoke: () => void sessions.delete(token) }
    },
    close(): Promise<void> {
      closed = true
      sessions.clear()
      return host.close()
    }
  }
}
