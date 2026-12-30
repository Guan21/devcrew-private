import { z } from 'zod'
import { harnessPulseSchema, type HarnessPulse } from '../../shared/harness/control'
import type { BindingOperation } from './coordinator-binding'
import { Pause } from './worker-proof'
import { RuntimeClientError } from '../runtime/types'

const decisionTimeoutMs = 600_000
export type WaitingPhase = 'ready' | 'resumable' | 'blocked'

const fields = harnessPulseSchema.shape
const waitingWorker = z.object({
  run: fields.target.shape.run,
  status: z.literal('running'),
  reason: z.literal('human_input'),
  attention: fields.attention.unwrap(),
  attentionTaskId: fields.attentionTaskId.unwrap(),
  tasks: fields.tasks
})

// Display only the selected live dispatch. Status reports also carry private execution evidence.
export function workerWaitDetails(run: string, state: unknown) {
  const parsed = waitingWorker.safeParse(state)
  if (!parsed.success || parsed.data.run !== run) {
    return
  }
  const { attention, attentionTaskId, tasks } = parsed.data
  const matching = tasks.filter((task) => task.taskId === attentionTaskId)
  const task = matching[0]
  if (
    matching.length !== 1 ||
    task.state !== 'running' ||
    !task.dispatchId ||
    tasks.some((other) => other !== task && other.dispatchId === task.dispatchId)
  ) {
    return
  }
  return { attention, node: task.id, taskId: task.taskId, dispatchId: task.dispatchId }
}

export function workerWaitMessage(wait: ReturnType<typeof workerWaitDetails>) {
  if (!wait) {
    return 'Waiting for worker progress. Check DevCrew > Automations > Harness.'
  }
  const need = wait.attention === 'human_input' ? 'input' : wait.attention
  return `Worker ${wait.node} (Task ${wait.taskId}, Dispatch ${wait.dispatchId}) needs ${need}. In DevCrew > Automations > Harness, choose Open worker if available, or find the same Worker in its worktree. Review the request there.`
}

export function decisionExpired(phase: WaitingPhase, run?: string, state?: unknown): never {
  const lastWorkerWait = phase === 'blocked' && run ? workerWaitDetails(run, state) : undefined
  const action =
    phase === 'blocked'
      ? lastWorkerWait
        ? `At the last check, ${workerWaitMessage(lastWorkerWait)}`
        : 'Inspect Worker progress in DevCrew > Automations > Harness.'
      : 'Open DevCrew → Automations → Harness. A terminal command approval does not approve worker starts.'
  const waitingFor = {
    ready: 'desktop start approval',
    resumable: 'desktop resume approval',
    blocked: 'worker progress'
  }[phase]
  throw new RuntimeClientError(
    'harness_control_unavailable',
    `The 10-minute window for ${waitingFor} expired. ${action} Active workers may continue. Check the Run, workers and checkpoint before reconnecting once from the same coordinator with the same Run and options. Do not repeat dispatches.`,
    {
      reason: phase === 'blocked' ? 'worker_wait_timeout' : 'desktop_approval_timeout',
      phase,
      timeoutMs: decisionTimeoutMs,
      ...(phase === 'blocked' && run && { run }),
      ...(lastWorkerWait && { lastWorkerWait })
    }
  )
}

export function connectionDeadline() {
  const monotonic = performance.now() + decisionTimeoutMs
  const waitUntil = Date.now() + decisionTimeoutMs
  const remaining = () => Math.min(monotonic - performance.now(), waitUntil - Date.now())
  return { waitUntil, remaining, expired: () => remaining() <= 0 }
}

export type ConnectionProgress = {
  operation:
    | 'status.get'
    | BindingOperation
    | 'orchestration.harnessPulse'
    | 'status'
    | 'resume'
    | 'supervise'
  phase: HarnessPulse['phase'] | 'binding' | 'revalidate' | 'status'
  seq: number
  lastConfirmedPulse?: { phase: HarnessPulse['phase']; seq: number }
}

const failures = {
  coordinator_disconnected: 'The coordinator lost contact with the local runtime.',
  runtime_changed: 'The active runtime changed.',
  binding_changed: 'The coordinator, Run generation or worktree changed.',
  approval_invalidated: 'The approved session or execution binding changed.',
  missing_launch_proof:
    'The runtime rejected coordinator access. Check the original DevCrew agent terminal and its launch proof. A shell or terminal ID alone cannot establish ownership. Do not transfer credentials.',
  plan_changed: 'The execution plan changed or is unavailable.'
}

export function unavailable(
  reason?: keyof typeof failures,
  details?: ConnectionProgress & { runtimeCode: string }
): never {
  throw new RuntimeClientError(
    'harness_control_unavailable',
    `${reason ? failures[reason] : 'Local coordinator or desktop approval unavailable.'} Check the Run and checkpoint before reconnecting. Active workers may continue.`,
    reason
      ? { reason: reason === 'missing_launch_proof' ? 'approval_invalidated' : reason, ...details }
      : undefined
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
      unavailable('missing_launch_proof')
    }
  }
  throw error
}
