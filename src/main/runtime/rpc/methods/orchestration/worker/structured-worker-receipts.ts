import { parseWorkerTerminalHostScope } from '../../../../../../shared/worker-terminal-host-scope'
import { codexWorkerUsage } from '../../../../../codex/codex-worker-usage'
import type { OrchestrationDb } from '../../../../orchestration/db'
import type { DispatchContextRow, WorkerDispatchRow } from '../../../../orchestration/types'
import { workerReportObservation } from '../../../../orchestration/worker-report-observation'
import type { WorkerTerminalResourceRow } from '../../../../orchestration/worker-terminal-ownership'
import {
  isStructuredWorkerHandle,
  sessionIdFromStructuredWorkerIncarnation,
  structuredWorkerPaneKeyBelongsToSession
} from '../../../../structured-worker-identity'
import { readStructuredCodexTurn } from './structured-fleet-status'

function acceptedReport(db: OrchestrationDb, dispatch: DispatchContextRow) {
  const task = db.getTask(dispatch.task_id)
  if (task?.status !== 'completed' || task.run_id !== dispatch.run_id || !task.result) {
    return
  }
  // Only lifecycle reconciliation writes this fact in the worker_done settlement transaction.
  const reports = db
    .getAttemptObservationFacts(dispatch.id)
    .filter((f) => f.facet === 'worker_report')
  const fact = reports[0]
  if (
    reports.length !== 1 ||
    fact.taskId !== task.id ||
    fact.dispatchId !== dispatch.id ||
    fact.authorityClock !== 'home' ||
    fact.payload.status !== 'accepted' ||
    fact.payload.outcome !== 'succeeded' ||
    fact.payload.late ||
    fact.payload.reportId !== fact.id
  ) {
    return
  }
  const messageId = /^worker_report:(msg_[a-zA-Z0-9_-]{1,120})$/.exec(fact.id)?.[1]
  if (!messageId) {
    return
  }
  const message = db.getMessageById(messageId)
  if (
    message?.type !== 'worker_done' ||
    message.run_id !== dispatch.run_id ||
    message.delivery_contract !== 'current_delivery' ||
    message.from_handle !== dispatch.assignee_handle ||
    (message.sender_pane_key != null && message.sender_pane_key !== dispatch.assignee_pane_key) ||
    message.to_handle !== `run:${dispatch.run_id}` ||
    !message.payload
  ) {
    return
  }
  const origin = workerReportObservation(message)
  if (fact.authorityId !== origin.authorityId || fact.homeReceivedAt !== origin.homeReceivedAt) {
    return
  }
  try {
    const result = JSON.parse(task.result) as Record<string, unknown>
    const payload = JSON.parse(message.payload) as Record<string, unknown>
    if (
      result?.messageId === messageId &&
      result.provenance === 'worker_report' &&
      result.outcome === 'succeeded' &&
      result.reportedBy === message.from_handle &&
      result.completedBy === message.from_handle &&
      result.subject === message.subject &&
      result.body === message.body &&
      message.body.trim() &&
      payload?.dispatchId === dispatch.id &&
      payload.taskId === task.id &&
      payload.outcome === 'succeeded' &&
      !Object.hasOwn(payload, '_orcaLifecycleRejection')
    ) {
      return {
        source: 'worker_report' as const,
        runId: dispatch.run_id,
        taskId: task.id,
        dispatchId: dispatch.id,
        messageId
      }
    }
  } catch {
    // Incomplete historical rows remain inspectable, never resumable.
  }
  return undefined
}

export function structuredWorkerReceipts(
  db: OrchestrationDb,
  runtimeId: string,
  dispatch: DispatchContextRow,
  worker: WorkerDispatchRow,
  resource: WorkerTerminalResourceRow | null | undefined,
  observation: { exact: boolean; status: string }
) {
  const sessionId = sessionIdFromStructuredWorkerIncarnation(dispatch.process_incarnation)
  const handle = dispatch.assignee_handle
  const succeeded = worker.state === 'succeeded' && dispatch.status === 'completed'
  const failed = worker.state === 'failed' && dispatch.status === 'failed'
  const released =
    observation.status === 'exited' &&
    resource?.ownership_state === 'released' &&
    resource.release_state === 'released' &&
    !!resource.release_completed_at &&
    !resource.release_error
  if (
    !(succeeded || failed) ||
    !sessionId ||
    !handle ||
    !isStructuredWorkerHandle(handle) ||
    !observation.exact ||
    !['live', 'exited'].includes(observation.status) ||
    !runtimeId ||
    worker.runtime_epoch !== runtimeId ||
    worker.dispatch_id !== dispatch.id ||
    worker.agent_terminal_handle !== handle ||
    !worker.worktree_id ||
    !structuredWorkerPaneKeyBelongsToSession(dispatch.assignee_pane_key, sessionId) ||
    parseWorkerTerminalHostScope(dispatch.host_scope)?.kind !== 'local' ||
    !resource ||
    resource.owner_dispatch_id !== dispatch.id ||
    resource.origin_dispatch_id !== dispatch.id ||
    (!released &&
      (resource.ownership_state !== 'owned' || resource.release_state !== 'not_requested')) ||
    resource.terminal_handle !== handle ||
    resource.worktree_id !== worker.worktree_id ||
    resource.pane_key !== dispatch.assignee_pane_key ||
    resource.process_incarnation !== dispatch.process_incarnation ||
    resource.endpoint_id !== runtimeId ||
    resource.endpoint_incarnation !== dispatch.process_incarnation ||
    parseWorkerTerminalHostScope(resource.host_scope)?.kind !== 'local'
  ) {
    return
  }

  const modelEvidence = codexWorkerUsage(sessionId)?.receipt(dispatch.id)
  if (observation.status === 'live') {
    const turn = readStructuredCodexTurn(handle, worker.worktree_id, Date.now())
    if (
      !turn ||
      turn.identity.handle !== handle ||
      turn.identity.sessionId !== sessionId ||
      turn.identity.paneKey !== resource.pane_key ||
      turn.identity.processIncarnation !== dispatch.process_incarnation ||
      (modelEvidence && turn.turnId !== modelEvidence.turnId) ||
      turn.summary.status === 'attention' ||
      turn.journal.items.some(
        ({ body }) =>
          (body.kind === 'approval' || body.kind === 'question') &&
          body.resolution.state === 'pending'
      )
    ) {
      return
    }
  } else if (!modelEvidence) {
    return
  }
  const completionEvidence =
    succeeded &&
    worker.stage === 'settled' &&
    !worker.last_error &&
    !dispatch.last_failure &&
    dispatch.completed_at &&
    dispatch.capability_revoked_at &&
    acceptedReport(db, dispatch)
  return {
    ...(modelEvidence ? { modelEvidence } : {}),
    ...(completionEvidence ? { completionEvidence } : {})
  }
}
