import { expect, it } from 'vitest'
import { projectOrchestrationFleetAttention } from '../../shared/orchestration-fleet-attention'
import { InitialWorkerStatus, type Observation } from './worker-proof'
import { verifyReport } from './repair'

const ids = { taskId: 'task_implement', runId: 'run_orders', dispatchId: 'ctx_orders' }
const handle = 'structworker_example'
const attempt = { ...ids, id: 'implement', state: 'running' as const }
function completed(): Observation {
  return {
    dispatch: { ...ids, id: ids.dispatchId, assigneeHandle: handle, status: 'completed' },
    worker: {
      dispatchId: ids.dispatchId,
      state: 'succeeded',
      stage: 'settled',
      runtimeEpoch: 'runtime',
      agentTerminalHandle: handle,
      worktreeId: 'workspace',
      startOptions: { agent: 'codex', worktree: 'selector', mode: { mode: 'structured' } },
      completionEvidence: { source: 'worker_report', ...ids, messageId: 'msg_report' }
    },
    observation: { exactWorker: true, status: 'live' },
    projection: {
      ...ids,
      workspace: { id: 'workspace' },
      host: { kind: 'local' },
      outcome: 'succeeded',
      liveness: { verdict: 'unverifiable', reason: 'missing_status' },
      attention: { categories: ['unverifiable', 'root_completion'], requiresAction: true }
    }
  }
}
function check(value: Observation) {
  return new InitialWorkerStatus('runtime').check(
    value,
    attempt,
    ids.runId,
    'workspace',
    'selector',
    'codex'
  )
}

it('keeps missing_status visible but accepts a host-attested settled Codex report', () => {
  const value = completed()
  expect(check(value)).toBe(true)
  expect(value.projection.liveness.verdict).toBe('unverifiable')
})

it('continues with the original receipt after the final fleet heartbeat ages out', () => {
  const v = completed()
  const liveness = { verdict: 'unverifiable' as const, reason: 'stale_status' }
  v.projection.liveness = liveness
  v.projection.attention = projectOrchestrationFleetAttention({
    isRoot: true,
    outcome: 'succeeded',
    liveness
  })
  expect(check(v)).toBe(true)
  delete v.worker.completionEvidence
  expect(() => check(v)).toThrow()
})

it.each([
  'runtime',
  'terminal',
  'dispatch',
  'run',
  'task',
  'assignee',
  'source',
  'receipt',
  'unknown',
  'error',
  'approval',
  'failed',
  'pending',
  'foreign',
  'stale_lease'
])('rejects %s despite a successful worker state', (fault) => {
  const v = completed()
  if (fault === 'runtime') {
    v.worker.runtimeEpoch = 'old'
  }
  if (fault === 'terminal') {
    v.observation!.exactWorker = false
  }
  if (fault === 'dispatch') {
    v.worker.completionEvidence!.dispatchId = 'ctx_other'
  }
  if (fault === 'run') {
    v.worker.completionEvidence!.runId = 'run_other'
  }
  if (fault === 'task') {
    v.worker.completionEvidence!.taskId = 'task_other'
  }
  if (fault === 'assignee') {
    v.worker.agentTerminalHandle = 'other'
  }
  if (fault === 'source') {
    v.worker.startOptions.mode = { mode: 'terminal' }
  }
  if (fault === 'receipt') {
    delete v.worker.completionEvidence
  }
  if (fault === 'unknown') {
    v.projection.liveness.reason = 'host_unavailable'
  }
  if (fault === 'error') {
    v.projection.attention.categories.push('error')
  }
  if (fault === 'approval') {
    v.projection.attention.categories.push('approval')
  }
  if (fault === 'failed') {
    v.projection.outcome = 'failed'
  }
  if (fault === 'pending') {
    v.dispatch.status = 'dispatched'
  }
  if (fault === 'foreign') {
    v.projection.host.kind = 'remote'
  }
  if (fault === 'stale_lease') {
    v.observation!.status = 'unverifiable'
  }
  expect(() => check(v)).toThrow()
})

it('refuses a worker report substituted in both the editable result and the inbox', () => {
  const value = completed()
  const report = { body: 'finished', subject: 'done', outcome: 'succeeded', filesModified: [] }
  const row = JSON.stringify({
    ...report,
    provenance: 'worker_report',
    messageId: 'msg_substitute',
    reportedBy: handle,
    completedBy: handle
  })
  const message = {
    ...report,
    id: 'msg_substitute',
    type: 'worker_done',
    from_handle: handle,
    to_handle: 'run:run_orders',
    run_id: ids.runId,
    delivery_contract: 'current_delivery',
    payload: JSON.stringify({ ...ids, ...report })
  }
  expect(() =>
    verifyReport(ids.runId, attempt, value, row, { count: 1, messages: [message] })
  ).toThrow()
})
