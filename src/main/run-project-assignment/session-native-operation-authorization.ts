import type {
  SessionNativeOperation,
  SessionNativeOperationDependencies,
  SessionNativeOperationPorts
} from './session-native-operation-contracts'
import { waitForPromiseWithSignal } from '../../shared/abort-signal-reason'

export async function verifySessionNativeOperationChild(
  op: SessionNativeOperation,
  ports: SessionNativeOperationPorts,
  check: () => void
) {
  await waitForPromiseWithSignal(
    Promise.resolve().then(() => {
      check()
      return ports.verifyChild(op)
    }),
    op.abort.signal
  )
  check()
  if (!ports.childCurrent(op)) {
    throw new Error('ISOLATED_CHILD_VERIFICATION_UNPROVEN')
  }
  op.environmentVerified = true
  check()
}

export function operationAuthorizationFailure(
  op: SessionNativeOperation,
  d: SessionNativeOperationDependencies,
  ports: SessionNativeOperationPorts,
  now: number,
  submission: Readonly<{ operation: SessionNativeOperation; requestId: string }> | undefined,
  includeCapture: boolean
) {
  if (now >= op.proof.expiresAt) {
    return 'GRANT_EXPIRED'
  }
  if (
    op.consumed &&
    (submission?.operation !== op ||
      op.requestId !== submission.requestId ||
      !d.allowSubmit(op, submission.requestId))
  ) {
    return 'REAL_TURN_NOT_AUTHORIZED'
  }
  if (
    !d.enabled() ||
    d.document.current() !== op.document ||
    d.source.current(op.proof.workspaceId) !== op.proof ||
    (op.launchPermitted && !ports.mayStart(op)) ||
    (op.environmentVerified && !ports.childCurrent(op)) ||
    (includeCapture && op.capture && !op.capture.checkCapturedCurrent()) ||
    (op.ledger && !ports.checkRecords(op))
  ) {
    return 'IDENTITY_CHANGED'
  }
  return undefined
}
