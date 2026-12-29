import type { HarnessPulse } from '../../shared/harness/control'
import type { BindingOperation } from './coordinator-binding'
import { Pause } from './worker-proof'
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

export type ConnectionProgress = {
  operation: BindingOperation | 'orchestration.harnessPulse' | 'status' | 'resume' | 'supervise'
  phase: HarnessPulse['phase'] | 'binding' | 'revalidate' | 'status'
  seq: number
  lastConfirmedPulse?: { phase: HarnessPulse['phase']; seq: number }
}

const failures = {
  coordinator_disconnected: 'The coordinator lost contact with the local runtime.',
  runtime_changed: 'The active runtime changed.',
  binding_changed: 'The coordinator, Run generation or worktree changed.',
  approval_invalidated: 'The approved session or execution binding changed.',
  plan_changed: 'The execution plan changed or is unavailable.'
}

export function unavailable(
  reason?: keyof typeof failures,
  details?: ConnectionProgress & { runtimeCode: string }
): never {
  throw new RuntimeClientError(
    'harness_control_unavailable',
    `${reason ? failures[reason] : 'Local coordinator or desktop approval unavailable.'} Check the Run and checkpoint before reconnecting. Active workers may continue.`,
    reason ? { reason, ...details } : undefined
  )
}

export function connectionFailure(error: unknown, progress: ConnectionProgress): never {
  if (error instanceof Pause) {
    if (error.message === 'runtime_changed') {
      unavailable('runtime_changed')
    }
    if (['run_changed', 'binding_changed', 'workspace_changed'].includes(error.message)) {
      unavailable('binding_changed')
    }
  }
  if (error instanceof RuntimeClientError) {
    if (error.code === 'harness_runtime_mismatch') {
      unavailable('runtime_changed')
    }
    if (['runtime_timeout', 'runtime_unavailable'].includes(error.code)) {
      unavailable('coordinator_disconnected', { ...progress, runtimeCode: error.code })
    }
    if (error.code === 'consumer_fenced') {
      unavailable('approval_invalidated')
    }
  }
  throw error
}
