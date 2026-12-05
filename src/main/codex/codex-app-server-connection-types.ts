import type { CodexAppServerLaunchAdmission } from './codex-app-server-launch-admission'

export type CodexAppServerServerRequest = {
  id: number | string
  method: string
  params: unknown
}

export type CodexAppServerConnectionHandlers = {
  onNotification?: (method: string, params: unknown) => void
  onServerRequest?: (request: CodexAppServerServerRequest) => void
  onUnhandledFrame?: (kind: string, payload: unknown) => void
  onExit?: (error: Error) => void
}

export type CodexAppServerConnection = {
  readonly pid: number | undefined
  readonly closed: boolean
  /** Only the initialize response on this transport can attest the adopted home. */
  readonly initializedCodexHome?: string
  request: (
    method: string,
    params?: Record<string, unknown>,
    options?: { timeoutMs?: number }
  ) => Promise<unknown>
  notify: (method: string, params?: Record<string, unknown>) => void
  respond: (id: number | string, result: unknown) => void
  respondWithError: (id: number | string, code: number, message: string) => void
  /** Stops provider stdout at a record boundary while a durable sink drains. */
  pauseReading?: () => void
  /** Continues with any records retained from the chunk that triggered the pause. */
  resumeReading?: () => void
  /** Resolves true only after the child emitted `exit` or `close`; false is unproven. */
  close: () => Promise<boolean>
}

export type CodexAppServerLaunch = {
  command: string
  args: string[]
  cwd?: string
  env?: Record<string, string>
  envToDelete?: readonly string[]
  /** Main-private opt-in; ordinary structured sessions retain their existing policy. */
  admission?: CodexAppServerLaunchAdmission
}
