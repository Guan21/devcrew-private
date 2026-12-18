/**
 * #191 G2-C3 — volatile Renderer projection. This is NOT mounted in the UI.
 * UI selection is a display filter, never a GitHub access grant.
 */
import type { GitHubFactSnapshot } from '../../../shared/github/project-facts-read-model'
import {
  SELECTED_PR_VIEW_MAX_AGE_MS,
  readSelectedPrViewFacts,
  type SelectedPrViewFacts
} from '../../../shared/github/project-source-renderer-view-contract'

export type SelectedPrViewScope = Readonly<{
  projectId: string
  repositoryId: number
  prNumber: number
  bindingRevision: number
}>

const validScope = (s: SelectedPrViewScope | null): s is SelectedPrViewScope =>
  !!s &&
  typeof s.projectId === 'string' &&
  s.projectId.length > 0 &&
  Number.isSafeInteger(s.repositoryId) &&
  s.repositoryId > 0 &&
  Number.isSafeInteger(s.prNumber) &&
  s.prNumber > 0 &&
  Number.isSafeInteger(s.bindingRevision) &&
  s.bindingRevision >= 0

export function createVolatileSelectedPrView(nowMs: () => number = Date.now) {
  let scope: SelectedPrViewScope | null = null
  let visible: GitHubFactSnapshot | null = null
  let expiry: ReturnType<typeof setTimeout> | undefined
  let maxRevision = -1
  let disposed = false
  const observers = new Set<() => void>()

  const notify = (): void => {
    for (const observer of observers) {
      try {
        observer()
      } catch {
        /* continue releasing independent listeners */
      }
    }
  }
  const clear = (): void => {
    if (!visible) {
      return
    }
    clearTimeout(expiry)
    expiry = undefined
    visible = null
    notify()
  }

  const time = () => {
    try {
      return nowMs()
    } catch {
      return Number.NaN
    }
  }

  return {
    /** Changing even A->B->A always synchronously forgets prior facts. */
    select(next: SelectedPrViewScope | null): void {
      if (disposed) {
        return
      }
      // Publish the selection before observers can reenter with a newer decision.
      scope = validScope(next) ? { ...next } : null
      clear()
    },
    /** A safe packet is never a replacement for Main consent or a credential attestation. */
    receive(message: SelectedPrViewFacts): boolean {
      if (disposed || !validScope(scope)) {
        return false
      }
      const selected = scope
      const now = time()
      const input = readSelectedPrViewFacts(message, now)
      if (scope !== selected || disposed) {
        return false
      }
      if (!input || input.revision <= maxRevision) {
        clear()
        return false
      }
      const { packet } = input
      if (
        packet.projectId !== scope.projectId ||
        packet.prNumber !== scope.prNumber ||
        packet.snapshot.repository.id !== scope.repositoryId ||
        packet.snapshot.bindingRevision !== scope.bindingRevision
      ) {
        clear()
        return false
      }
      // This monotonic local revision cannot attest sender incarnation across
      // Renderer restart; the production installed sender is still absent.
      maxRevision = input.revision
      const next = structuredClone(packet.snapshot)
      const age = now - Date.parse(next.fetchedAt)
      clearTimeout(expiry)
      visible = next
      expiry = setTimeout(
        () => {
          if (visible === next) {
            clear()
          }
        },
        Math.floor(SELECTED_PR_VIEW_MAX_AGE_MS - age) + 1
      )
      notify()
      return true
    },
    /** Clear does not require a token, active selection, or a round-trip. */
    retire(): void {
      scope = null
      clear()
    },
    snapshot(): GitHubFactSnapshot | null {
      if (!visible) {
        return null
      }
      // Suspended renderers can resume before the expiry timer runs.
      const current = visible
      const age = time() - Date.parse(current.fetchedAt)
      if (current !== visible) {
        return null
      }
      if (!Number.isFinite(age) || age < 0 || age > SELECTED_PR_VIEW_MAX_AGE_MS) {
        clear()
        return null
      }
      return structuredClone(current)
    },
    subscribe(listener: () => void): () => void {
      if (disposed) {
        return () => undefined
      }
      observers.add(listener)
      return () => {
        observers.delete(listener)
      }
    },
    dispose(): void {
      if (disposed) {
        return
      }
      disposed = true
      scope = null
      clear()
      observers.clear()
    }
  }
}
