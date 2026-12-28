import { RuntimeClientError } from '../runtime/types'

const decisionTimeoutMs = 600_000
export type WaitingPhase = 'ready' | 'resumable' | 'blocked'

export function decisionExpired(phase: WaitingPhase): never {
  const waitingFor = {
    ready: 'desktop start approval',
    resumable: 'desktop resume approval',
    blocked: 'worker progress'
  }[phase]
  throw new RuntimeClientError(
    'harness_control_unavailable',
    `Timed out after 10 minutes waiting for ${waitingFor}. Active workers may continue. Check the Run, workers and checkpoint before reconnecting once from the same coordinator with the same Run and options. Do not repeat dispatches.`,
    {
      reason: phase === 'blocked' ? 'worker_wait_timeout' : 'desktop_approval_timeout',
      phase,
      timeoutMs: decisionTimeoutMs
    }
  )
}

export function connectionDeadline() {
  const monotonic = performance.now() + decisionTimeoutMs
  const waitUntil = Date.now() + decisionTimeoutMs
  return { waitUntil, expired: () => performance.now() >= monotonic || Date.now() >= waitUntil }
}
