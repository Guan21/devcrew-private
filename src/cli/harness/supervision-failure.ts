import type { DesktopControl } from './connect'
import type { HarnessPulse } from '../../shared/harness/control'
import { isOrchestrationRetryRequestId } from '../../shared/orchestration-retry-request-id'
import { RuntimeClientError } from '../runtime/types'
import { Pause, UnverifiableWorker } from './worker-proof'

const allowed = new Set([
  'consumer_fenced',
  'operation_unknown',
  'request_mismatch',
  'invalid_argument',
  'internal_error',
  'runtime_timeout',
  'runtime_unavailable',
  'runtime_busy',
  'runtime_error',
  'contract_mismatch',
  'task_not_found',
  'task_not_ready',
  'task_not_startable',
  'worker_not_found',
  'worker_start_failed',
  'worktree_not_found',
  'dispatch_not_found',
  'permission_denied',
  'unauthorized',
  'method_not_found',
  'harness_control_unavailable',
  'harness_runtime_mismatch',
  'terminal_not_found',
  'agent_not_found',
  'agent_unavailable',
  'nested_worker_depth_exceeded',
  'worker_limit_reached',
  'terminal_unavailable',
  'run_not_found'
])

export function supervisionFailure(error: unknown, operation: NonNullable<HarnessPulse['gap']>) {
  if (error instanceof RuntimeClientError && error.code === 'harness_staging_incomplete') {
    throw error
  }
  const data = error instanceof RuntimeClientError ? error.data : undefined
  const requestId =
    data && typeof data === 'object' && 'orchestrationRequestId' in data
      ? data.orchestrationRequestId
      : undefined
  const reason = error instanceof Pause ? error.message : 'runtime_unverified'
  // Runtime messages and arbitrary codes can contain private command text.
  const runtimeCode =
    error instanceof RuntimeClientError
      ? allowed.has(error.code)
        ? error.code
        : 'other_rpc'
      : error instanceof TypeError
        ? 'type_error'
        : error instanceof SyntaxError
          ? 'syntax_error'
          : 'unexpected'
  const gap =
    reason === 'human_input' && operation === 'worker_read'
      ? ('attention' as const)
      : error instanceof UnverifiableWorker
        ? error.gap
        : [
              'runtime_unverified',
              'task_blocked_or_failed',
              'test_evidence',
              'candidate_changed',
              'candidate_unverifiable',
              'model_evidence_changed',
              'inconsistent_completion'
            ].includes(reason)
          ? operation
          : undefined
  return {
    reason,
    gap,
    ...(reason === 'runtime_unverified' ? { runtimeCode } : {}),
    ...(isOrchestrationRetryRequestId(requestId) ? { requestId } : {})
  }
}

export function supervisionMessage(failure: ReturnType<typeof supervisionFailure>, run: string) {
  if (failure.gap === 'dispatch_history' && failure.runtimeCode === 'runtime_unavailable') {
    return `Supervision paused while reading dispatch history (runtime_unavailable). Verify Run ${run}, its coordinator and checkpoint before reconnecting. Active workers may continue. Do not repeat dispatches.`
  }
  const reason =
    failure.runtimeCode === 'harness_runtime_mismatch'
      ? 'runtime mismatch, use a new agent terminal in the matching DevCrew Beta installation'
      : failure.reason
  return `Supervision stopped (${reason}). Inspect Run ${run} before recovery. Active workers may continue.`
}

export async function stopSupervision(
  error: unknown,
  operation: NonNullable<HarnessPulse['gap']>,
  run: string,
  report: Parameters<DesktopControl['unverifiable']>[0],
  control?: DesktopControl
): Promise<never> {
  const failure = supervisionFailure(error, operation)
  const { gap } = failure
  if (gap && control && gap !== 'control' && gap !== 'binding') {
    await control.unverifiable(report, gap).catch(() => undefined)
  }
  throw new RuntimeClientError('harness_supervision_paused', supervisionMessage(failure, run), {
    ...report,
    ...failure
  })
}
