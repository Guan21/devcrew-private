import type { ProjectPrincipal } from './offline-team-project-membership'
import { randomBytes } from 'node:crypto'
import { clearTimeout, setTimeout } from 'node:timers'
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

  function beginSession(projectId: string) {
    const token = randomBytes(32).toString('base64url')
    let pending = true
    return {
      // The binding check precedes registration. A closed host cannot finish a pending login.
      current: () => !closed && (pending || !!activeSession(token)),
      finish(client: OfflineTeamProjectClient | null, device?: AbortSignal) {
        pending = false
        return issue(projectId, token, client, device)
      }
    }
  }

  function issue(
    projectId: string,
    token: string,
    client: OfflineTeamProjectClient | null,
    device?: AbortSignal
  ): { token: string; revoke: () => void; mapApproval: OfflineContextHandoffApproval } | null {
    if (closed || device?.aborted) {
      return null
    }
    const now = performance.now()
    for (const [token, session] of sessions) {
      if (session.expiresAt <= now) {
        retire(token)
      }
    }
    const expiresAt = now + sessionLifetimeMs
    if (!client) {
      return null
    }
    const lifetime = new AbortController()
    sessions.set(token, { projectId, expiresAt, client, lifetime })
    const cancel = () => retire(token)
    device?.addEventListener('abort', cancel, { once: true })
    const deadline = setTimeout(cancel, sessionLifetimeMs)
    deadline.unref()
    lifetime.signal.addEventListener(
      'abort',
      () => {
        clearTimeout(deadline)
        device?.removeEventListener('abort', cancel)
      },
      { once: true }
    )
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
  }

  return {
    origin: host.origin,
    registerDevice: (
      principal: ProjectPrincipal,
      key: Parameters<typeof journal.registerDevice>[1]
    ) => {
      if (closed) {
        throw new Error('Session host closed')
      }
      return journal.registerDevice(principal, key)
    },
    issue(projectId: string, principal: ProjectPrincipal) {
      if (closed) {
        return null
      }
      const login = beginSession(projectId)
      return login.finish(journal.connectMember(projectId, principal, login.current))
    },
    async authenticate(
      projectId: string,
      { actorId, clientId }: ProjectPrincipal,
      sign: Parameters<typeof journal.authenticateMember>[2]
    ) {
      if (closed) {
        return null
      }
      const login = beginSession(projectId)
      const verified = await journal.authenticateMember(
        projectId,
        { actorId, clientId },
        sign,
        login.current
      )
      return verified && login.finish(verified.client, verified.device)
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
