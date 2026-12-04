import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  SessionNativeRunBinding,
  SessionProjectProof,
  SessionNativeRunCapture,
  SessionNativeAttempt
} from './session-native-execution-contracts'
import { inspectSessionNativeTerminal } from './session-native-execution-identity'

export function createSessionNativeRunCaptures(input: {
  runtime: OrcaRuntimeService
  proof(workspaceId: string): SessionProjectProof | null
  runFingerprint(runId: string, expected: SessionProjectProof): string | null
  runs: Map<string, SessionNativeRunBinding>
  origins: Map<string, string>
}) {
  const usedRuns = new Set<string>()
  const reservedGrants = new Set<string>()
  const { runtime, proof, runFingerprint, runs, origins } = input
  function capture(
    handle: string,
    reservation?: {
      proof: SessionProjectProof
      current(): boolean
      acceptAttempt?: (input: SessionNativeAttempt) => boolean
    }
  ): SessionNativeRunCapture | null {
    const shell = inspectSessionNativeTerminal(runtime, handle)
    const current = shell && !shell.pty.launchAgent ? proof(shell.authority.worktreeId) : null
    if (
      !current ||
      usedRuns.has(current.grantId) ||
      (reservation
        ? current !== reservation.proof || !reservation.current()
        : reservedGrants.has(current.grantId))
    ) {
      return null
    }
    usedRuns.add(current.grantId)
    const captured = current
    const shellIdentity = JSON.stringify(shell!.authority)
    let spent = false
    return {
      complete(runId) {
        if (spent) {
          return
        }
        spent = true
        try {
          if (proof(captured.workspaceId) !== captured || (reservation && !reservation.current())) {
            return
          }
          const fingerprint = runFingerprint(runId, captured)
          const run = runtime.getOrchestrationDb().getRun(runId)
          if (
            fingerprint &&
            run?.coordinator_handle === handle &&
            JSON.stringify(inspectSessionNativeTerminal(runtime, handle)?.authority) ===
              shellIdentity
          ) {
            runs.set(runId, {
              proof: captured,
              fingerprint,
              current: reservation?.current,
              acceptAttempt: reservation?.acceptAttempt
            })
          }
        } catch {
          // Optional capture cannot change the committed Run or a successor operation.
        }
      },
      discard() {
        spent = true
      }
    }
  }
  return {
    capture,
    isReserved: (grantId: string) => reservedGrants.has(grantId),
    reserve(
      expected: SessionProjectProof,
      current: () => boolean,
      acceptAttempt?: (input: SessionNativeAttempt) => boolean
    ) {
      if (
        reservedGrants.has(expected.grantId) ||
        usedRuns.has(expected.grantId) ||
        proof(expected.workspaceId) !== expected
      ) {
        throw new Error('session_native_grant_unavailable')
      }
      reservedGrants.add(expected.grantId)
      for (const [identity, grant] of origins) {
        if (grant === expected.grantId) {
          origins.delete(identity)
        }
      }
      let disposed = false
      const valid = () => !disposed && proof(expected.workspaceId) === expected && current()
      return {
        capture: (handle: string) =>
          capture(handle, { proof: expected, current: valid, acceptAttempt }),
        recordOrigin(processIncarnation: string) {
          if (valid()) {
            origins.set(processIncarnation, expected.grantId)
          }
        },
        dispose() {
          disposed = true
        }
      }
    }
  }
}
