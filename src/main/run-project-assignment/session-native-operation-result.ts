import type { SessionNativeOperationResult } from '../../shared/session-native-execution'
import {
  SESSION_NATIVE_PROMPT,
  type SessionNativeOperation
} from './session-native-operation-contracts'

export function sessionNativeOperationSnapshot(
  op: SessionNativeOperation,
  now: number
): SessionNativeOperationResult {
  return {
    availability: 'NOT_PROVEN',
    state: op.state,
    operationRef: op.reference,
    projectId: op.proof.projectId,
    workspaceId: op.proof.workspaceId,
    expiresAt: Date.now() + Math.max(0, op.proof.expiresAt - now),
    prompt: SESSION_NATIVE_PROMPT,
    ...(op.reason ? { reason: op.reason } : {}),
    effects: [...op.effects]
  }
}
