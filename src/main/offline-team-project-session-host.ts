import { randomBytes } from 'node:crypto'
import type { OfflineContextHandoffApproval } from './manual-context-handoff-ipc'
import { createOfflineTeamMapWatch } from './offline-team-project-map-client'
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
  lifetime: AbortController
}

/** Local operators may issue sessions for existing grants. No issuance route is exposed. */
export async function startOfflineTeamProjectSessionHost(
  journal: ReturnType<typeof openOfflineTeamProjectJournal>
) {
  const sessions = new Map<string, Session>()
  let closed = false

  function retire(token: string) {
    const session = sessions.get(token)
    sessions.delete(token)
    session?.lifetime.abort()
  }

  function activeSession(token: string): Session | undefined {
    const session = sessions.get(token)
    if (session && session.expiresAt <= performance.now()) {
      retire(token)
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
    ): { token: string; revoke: () => void; mapApproval: OfflineContextHandoffApproval } | null {
      if (closed) {
        return null
      }
      const now = performance.now()
      for (const [token, session] of sessions) {
        if (session.expiresAt <= now) {
          retire(token)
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
      const lifetime = new AbortController()
      sessions.set(token, { projectId, expiresAt, client, lifetime })
      const current = () => client.canRead(projectId)
      const watchTeamMap = createOfflineTeamMapWatch({
        origin: host.origin,
        projectId,
        token,
        current,
        lifetime: lifetime.signal
      })
      return {
        token,
        revoke: () => retire(token),
        mapApproval: {
          readExportSelection: () => null,
          readImportSelection: () => null,
          watchTeamMap,
          subscribeInvalidation(listener) {
            if (!current()) {
              listener()
            } else {
              lifetime.signal.addEventListener('abort', listener, { once: true })
            }
            return () => lifetime.signal.removeEventListener('abort', listener)
          }
        }
      }
    },
    close(): Promise<void> {
      closed = true
      for (const token of sessions.keys()) {
        retire(token)
      }
      return host.close()
    }
  }
}
