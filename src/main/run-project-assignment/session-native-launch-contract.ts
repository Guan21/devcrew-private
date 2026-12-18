import type {
  CodexAppServerConnection,
  CodexAppServerLaunch
} from '../codex/codex-app-server-connection'

const ATTESTATION_FAILURES = [
  'LAUNCH_FACTS_CHANGED',
  'CONNECTION_CLOSED',
  'CONNECTION_PID_UNAVAILABLE',
  'INITIALIZED_HOME_UNAVAILABLE',
  'INITIALIZED_HOME_MISMATCH',
  'CONNECTION_ALREADY_BOUND',
  'PROCESS_START_TIME_UNAVAILABLE',
  'WINDOWS_PROCESS_IDENTITY_MISMATCH',
  'WINDOWS_PROCESS_IMAGE_UNAVAILABLE',
  'WINDOWS_PROCESS_IMAGE_MISMATCH',
  'POSIX_PROCESS_OWNER_MISMATCH',
  'POSIX_PROCESS_GROUP_MISMATCH',
  'POSIX_PROCESS_START_TIME_MISMATCH',
  'PROCESS_START_TIME_CHANGED',
  'PERSONAL_CONFIG_NOT_FILE',
  'PERSONAL_CONFIG_REVOKED',
  'PERSONAL_CONFIG_UNBOUNDED',
  'PERSONAL_CONFIG_ISOLATION_UNPROVEN',
  'PERSONAL_MCP_CONFIG_INVALID',
  'PERSONAL_CONFIG_LAYER_INVALID',
  'PERSONAL_CONFIG_LAYER_UNVERIFIABLE',
  'PERSONAL_CONFIG_CHANGED',
  'PERSONAL_CONFIG_FILE_CHANGED',
  'PERSONAL_CONFIG_PROPERTY_ORDER_CHANGED',
  'PERSONAL_CONFIG_RESPONSE_CHANGED',
  'PERSONAL_MCP_NAME_INVALID',
  'ATTESTATION_QUERY_FAILED',
  'ATTESTATION_REASON_UNAVAILABLE'
] as const
export type SessionNativeAttestationFailure = (typeof ATTESTATION_FAILURES)[number]

export function readSessionNativeAttestationFailure(
  value: unknown
): SessionNativeAttestationFailure | null {
  return typeof value === 'string' &&
    ATTESTATION_FAILURES.includes(value as SessionNativeAttestationFailure)
    ? (value as SessionNativeAttestationFailure)
    : null
}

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
  readAttestationFailure?(): SessionNativeAttestationFailure | null
}
