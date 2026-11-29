import type { RuntimeTerminalPromptDelivery } from '../../shared/runtime-terminal-contracts'
import type { SessionNativeExecutionResult } from '../../shared/session-native-execution'

export type SessionProjectProof = Readonly<{
  projectId: string
  workspaceId: string
  grantId: string
  ownershipEpoch: string
  sessionId: string
  expiresAt: number
  canonicalRoot: string
}>
export type SessionProjectSource = {
  current(workspaceId: string): SessionProjectProof | null
  subscribe(listener: () => void): () => void
}
export type SessionNativeAttempt = {
  runId: string
  taskId: string
  dispatchId: string
  terminalHandle: string
  created: boolean
  structured: boolean
  requestId: string
}
export type SessionNativeRunBinding = { proof: SessionProjectProof; fingerprint: string }

export type SessionNativeExecutionRegistry = {
  captureRunCreation(handle: string): { complete(runId: string): void; discard(): void } | null
  captureAttempt(input: SessionNativeAttempt): void
  observeTurn(dispatchId: string, prompt?: RuntimeTerminalPromptDelivery): void
  read(projectId: string): SessionNativeExecutionResult
  subscribe(listener: () => void): () => void
  invalidate(): void
  dispose(): void
}
