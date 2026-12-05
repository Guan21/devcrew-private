export type CodexAppServerLaunchAdmission = {
  signal: AbortSignal
  check(): void
}

export function assertCodexAppServerLaunchAdmission(
  admission?: CodexAppServerLaunchAdmission
): void {
  if (admission?.signal.aborted) {
    throw new Error('codex app-server launch was revoked')
  }
  admission?.check()
  if (admission?.signal.aborted) {
    throw new Error('codex app-server launch was revoked')
  }
}

export function bindCodexAppServerLaunchCancellation(
  admission: CodexAppServerLaunchAdmission | undefined,
  close: () => Promise<boolean>
): () => void {
  if (!admission) {
    return () => {}
  }
  const abort = () => {
    try {
      void close().catch(() => {})
    } catch {
      /* Exit proof remains the owner's responsibility. */
    }
  }
  admission.signal.addEventListener('abort', abort, { once: true })
  if (admission.signal.aborted) {
    abort()
  }
  return () => admission.signal.removeEventListener('abort', abort)
}
