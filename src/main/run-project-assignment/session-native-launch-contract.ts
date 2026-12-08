import type {
  CodexAppServerConnection,
  CodexAppServerLaunch
} from '../codex/codex-app-server-connection'

export type SessionNativeLaunch = {
  launch: CodexAppServerLaunch & { cwd: string }
  readThreadConfig?(): Readonly<Record<string, unknown>> | null
  current(): boolean
  verifyEnvironment(): Promise<boolean>
  readChildEvidence(): Readonly<{
    pid: number
    creationTimeMs: number
    imagePath: string
    codexHome: string
  }> | null
  acceptsConnection(connection: CodexAppServerConnection): Promise<boolean>
}
