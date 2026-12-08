import type {
  RuntimeTerminalPromptDelivery,
  RuntimeTerminalSend
} from '../../shared/runtime-terminal-contracts'
import type {
  SessionNativeExecutionResult,
  SessionNativeOperationResult,
  SessionNativeOperationState
} from '../../shared/session-native-execution'
import type {
  SessionProjectProof,
  SessionProjectSource
} from './session-native-execution-contracts'
import type { SessionNativeOperationLedger } from './session-native-operation-domain'
import type { reserveSessionNativeOperationCapture } from './session-native-operation-capture'

export const SESSION_NATIVE_PROMPT =
  'Call offline_echo with text set to OFFLINE_TOOL_OK. After receiving its real result, reply with that result. /no_think'
export type SessionNativeRole = 'coordinator' | 'agent'
export type SessionNativeOperation = {
  readonly reference: string
  readonly sequence: number
  readonly document: object
  readonly proof: SessionProjectProof
  readonly abort: AbortController
  readonly roles: Record<
    SessionNativeRole,
    { terminalHandle: string; tabId: string; leafId: string; paneKey: string }
  >
  state: SessionNativeOperationState
  consumed: boolean
  reason?: string
  ledger?: SessionNativeOperationLedger
  capture?: ReturnType<typeof reserveSessionNativeOperationCapture>
  requestId?: string
  retired?: string
  uncertainSpawn: boolean
  pending: boolean
  effects: string[]
  failures: unknown[]
  launchPermitted: boolean
  environmentVerified: boolean
}

// These ports are Main-only; neither tickets nor launch policy cross IPC.
export type SessionNativeOperationPorts = {
  mayStart(operation: SessionNativeOperation): boolean
  verifyChild(operation: SessionNativeOperation): Promise<void>
  childCurrent(operation: SessionNativeOperation): boolean
  reserve(
    operation: SessionNativeOperation,
    check: () => void
  ): NonNullable<SessionNativeOperation['capture']>
  create(
    operation: SessionNativeOperation,
    role: SessionNativeRole,
    check: () => void
  ): Promise<void>
  createRecords(operation: SessionNativeOperation, check: () => void): SessionNativeOperationLedger
  checkRecords(operation: SessionNativeOperation): boolean
  wait(operation: SessionNativeOperation): Promise<void>
  commit(operation: SessionNativeOperation, check: () => void): SessionNativeOperationLedger
  recordAttempt(operation: SessionNativeOperation): void
  send(
    operation: SessionNativeOperation,
    options: { beforeWrite(ptyId: string): void }
  ): Promise<RuntimeTerminalSend>
  observe(
    operation: SessionNativeOperation,
    prompt: RuntimeTerminalPromptDelivery,
    check: () => void
  ): Promise<void>
  retire(operation: SessionNativeOperation, isCurrentSlot: () => boolean): { status: string }
  readProof(projectId: string): SessionNativeExecutionResult
  resourcesRetired?(operation: SessionNativeOperation): boolean
}
export type SessionNativeOperationDependencies = {
  source: SessionProjectSource
  document: { current(): object | null }
  enabled(): boolean
  allowSubmit(operation: SessionNativeOperation, requestId: string): boolean
  ports?: SessionNativeOperationPorts
  now?: () => number
  recordEvidence?(operation: SessionNativeOperation): void
}
export type SessionNativeOperationController = {
  prepare(scope: {
    projectId: string
    workspaceId: string
    prompt?: string
  }): Promise<SessionNativeOperationResult>
  submit(reference: string): Promise<SessionNativeOperationResult>
  read(projectId: string): SessionNativeOperationResult | null
  revoke(): void
  canAuthorize(): boolean
  subscribe(listener: () => void): () => void
  dispose(): void
}
