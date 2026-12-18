import type { RuntimeTerminalPromptDelivery } from '../../shared/runtime-terminal-contracts'
import { randomUUID } from 'node:crypto'
import type { SessionNativeExecutionResult } from '../../shared/session-native-execution'
import type {
  SessionNativeAttempt,
  SessionProjectProof
} from './session-native-execution-contracts'

export function createSessionNativeStartedProof(
  input: SessionNativeAttempt,
  proof: SessionProjectProof,
  agentInstanceId: string
): SessionNativeExecutionResult {
  return Object.freeze({
    availability: 'PROVEN',
    evidenceId: randomUUID(),
    snapshotExpiresAt: 0,
    projectId: proof.projectId,
    workspaceId: proof.workspaceId,
    runId: input.runId,
    taskId: input.taskId,
    attemptId: input.dispatchId,
    agent: 'codex',
    agentInstanceId,
    requestId: input.requestId
  })
}

const hooks = new WeakMap<object, string>()
const identity = (prompt: RuntimeTerminalPromptDelivery): string =>
  JSON.stringify([prompt.requestId, prompt.processIncarnation, prompt.generation, prompt.provider])

// Local execution evidence never crosses RPC serialization or durable mutation receipts.
export function recordSessionNativeTurnEvidence(
  prompt: RuntimeTerminalPromptDelivery,
  kind: 'hook' | 'lifecycle' | undefined
): RuntimeTerminalPromptDelivery {
  if (kind === 'hook') {
    hooks.set(prompt, identity(prompt))
  }
  return prompt
}

export function hasSessionNativeHookEvidence(prompt: RuntimeTerminalPromptDelivery): boolean {
  return hooks.get(prompt) === identity(prompt)
}
