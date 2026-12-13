import type { OfflineContextHandoffApproval } from './manual-context-handoff-ipc'
import type { ProjectPrincipal } from './offline-team-project-membership'
import { startOfflineTeamProjectSessionHost } from './offline-team-project-session-host'

type Host = Awaited<ReturnType<typeof startOfflineTeamProjectSessionHost>>
export type TeamDesktopAccess = Readonly<{
  journal: Parameters<typeof startOfflineTeamProjectSessionHost>[0]
  principal: ProjectPrincipal
  sign: Parameters<Host['authenticate']>[2]
  projectIds: readonly string[]
  signal: AbortSignal
}>

// Main owns the approved journal, device signer, project allowlist and profile lifetime.
export async function openTeamDesktopAccess({
  journal,
  principal,
  sign,
  projectIds,
  signal
}: TeamDesktopAccess) {
  const who = { actorId: principal.actorId, clientId: principal.clientId }
  const approved = new Set(projectIds)
  signal.throwIfAborted()
  const host = await startOfflineTeamProjectSessionHost(journal)
  const lifetime = new AbortController()
  function revoke() {
    signal.removeEventListener('abort', revoke)
    lifetime.abort()
    void host.close()
  }
  signal.addEventListener('abort', revoke, { once: true })
  if (signal.aborted) {
    revoke()
    signal.throwIfAborted()
  }
  const approval: OfflineContextHandoffApproval = {
    readImportSelection: () => null,
    readExportSelection: () => null,
    subscribeInvalidation(listener) {
      if (lifetime.signal.aborted) {
        listener()
      } else {
        lifetime.signal.addEventListener('abort', listener, { once: true })
      }
      return () => lifetime.signal.removeEventListener('abort', listener)
    },
    watchTeamMap(projectId, disconnected) {
      if (!approved.has(projectId) || disconnected.aborted || lifetime.signal.aborted) {
        return null
      }
      return (async function* () {
        if (disconnected.aborted || lifetime.signal.aborted) {
          return
        }
        const session = await host.authenticate(projectId, who, sign)
        if (!session) {
          return
        }
        try {
          const updates = session.mapApproval.watchTeamMap?.(projectId, disconnected)
          if (updates) {
            yield* updates
          }
        } finally {
          session.revoke()
        }
      })()
    }
  }
  return { approval, revoke }
}
