import { expect, it, vi } from 'vitest'
import { mintStructuredWorkerPaneKey } from '../../../../structured-worker-identity'
import { structuredWorkerReceipts } from './structured-worker-receipts'

const live = vi.hoisted(() => ({ turn: vi.fn(), receipt: vi.fn() }))
vi.mock('./structured-fleet-status', () => ({ readStructuredCodexTurn: live.turn }))
vi.mock('../../../../../codex/codex-worker-usage', () => ({
  codexWorkerUsage: () => ({ receipt: live.receipt })
}))

function fixture() {
  const sessionId = 'session'
  const paneKey = mintStructuredWorkerPaneKey(sessionId)
  const handle = 'structworker_example'
  const processIncarnation = 'structured:session'
  const host_scope = JSON.stringify({ kind: 'local', hostId: 'local' })
  const dispatch = {
    id: 'ctx_1',
    run_id: 'run_1',
    task_id: 'task_1',
    status: 'completed',
    assignee_handle: handle,
    assignee_pane_key: paneKey,
    process_incarnation: processIncarnation,
    host_scope,
    completed_at: '2026-01-01T00:00:01Z',
    capability_revoked_at: '2026-01-01T00:00:01Z'
  }
  const worker = {
    dispatch_id: dispatch.id,
    agent_terminal_handle: handle,
    runtime_epoch: 'runtime',
    state: 'succeeded',
    stage: 'settled',
    worktree_id: 'tree'
  }
  const resource = {
    ownership_state: 'owned',
    release_state: 'not_requested',
    owner_dispatch_id: dispatch.id,
    origin_dispatch_id: dispatch.id,
    terminal_handle: handle,
    worktree_id: 'tree',
    pane_key: paneKey,
    endpoint_id: 'runtime',
    endpoint_incarnation: processIncarnation,
    process_incarnation: processIncarnation,
    host_scope
  }
  const report = { subject: 'done', body: 'candidate' }
  const message = {
    ...report,
    id: 'msg_test',
    type: 'worker_done',
    run_id: 'run_1',
    from_handle: handle,
    to_handle: 'run:run_1',
    delivery_contract: 'current_delivery',
    created_at: '2026-01-01T00:00:00Z',
    payload: JSON.stringify({ dispatchId: 'ctx_1', taskId: 'task_1', outcome: 'succeeded' })
  }
  const task = {
    id: 'task_1',
    status: 'completed',
    run_id: 'run_1',
    result: JSON.stringify({
      ...report,
      provenance: 'worker_report',
      outcome: 'succeeded',
      reportedBy: handle,
      completedBy: handle,
      messageId: message.id
    })
  }
  const fact = {
    id: 'worker_report:msg_test',
    facet: 'worker_report',
    authorityClock: 'home',
    authorityId: 'run_home:run_1',
    taskId: 'task_1',
    dispatchId: 'ctx_1',
    homeReceivedAt: Date.parse(message.created_at),
    payload: { reportId: 'worker_report:msg_test', status: 'accepted', outcome: 'succeeded' }
  }
  const facts = [fact]
  const db = {
    getTask: () => task,
    getAttemptObservationFacts: () => facts,
    getMessageById: () => message
  }
  const identity = { handle, sessionId, paneKey, processIncarnation }
  const items: unknown[] = []
  const turn = { identity, turnId: 'turn', journal: { items }, summary: { status: 'idle' } }
  const observation = { exact: true, status: 'live' }
  const usage = { turnId: 'turn', dispatchId: 'ctx_1' }
  live.turn.mockReturnValue(turn)
  live.receipt.mockReturnValue(usage)
  const read = () =>
    structuredWorkerReceipts(
      db as never,
      'runtime',
      dispatch as never,
      worker as never,
      resource as never,
      observation
    )
  return {
    read,
    observation,
    identity,
    worker,
    dispatch,
    resource,
    facts,
    fact,
    message,
    task,
    turn,
    usage,
    items
  }
}

it('returns a non-bearer pointer only for an accepted, dispatch-bound report', () => {
  const f = fixture()
  expect(f.read()).toEqual({
    modelEvidence: f.usage,
    completionEvidence: {
      source: 'worker_report',
      dispatchId: 'ctx_1',
      taskId: 'task_1',
      runId: 'run_1',
      messageId: 'msg_test'
    }
  })
})

it('preserves model evidence of failed tasks without a completion receipt', () => {
  const f = fixture()
  f.dispatch.status = f.worker.state = 'failed'
  expect(f.read()).toEqual({ modelEvidence: f.usage })
})

it('requires a same-runtime usage receipt when the execution host has confirmed exit', () => {
  const f = fixture()
  f.observation.status = 'exited'
  Object.assign(f.resource, {
    ownership_state: 'released',
    release_state: 'released',
    release_completed_at: '2026-01-01T00:00:02Z'
  })
  live.turn.mockReturnValue(undefined)
  expect(f.read()?.completionEvidence?.messageId).toBe('msg_test')
  live.receipt.mockReturnValue(undefined)
  expect(f.read()).toBeUndefined()
})

it.each([
  'owner',
  'pane',
  'endpoint',
  'runtime',
  'host',
  'lease',
  'pending',
  'provider',
  'failed',
  'extra',
  'noFact',
  'rejected',
  'sender',
  'authority',
  'receipt',
  'task',
  'origin',
  'time',
  'revoked',
  'otherTurn',
  'unknown',
  'changed',
  'stale',
  'error'
])('refuses %s', (fault) => {
  const f = fixture()
  if (fault === 'owner') {
    f.resource.owner_dispatch_id = 'ctx_other'
  }
  if (fault === 'pane') {
    f.identity.paneKey = 'other'
  }
  if (fault === 'endpoint') {
    f.resource.endpoint_id = 'old'
  }
  if (fault === 'runtime') {
    f.worker.runtime_epoch = 'old'
  }
  if (fault === 'host') {
    f.resource.host_scope = '{}'
  }
  if (fault === 'lease') {
    live.turn.mockReturnValue(undefined)
  }
  if (fault === 'pending') {
    f.items.push({ body: { kind: 'approval', resolution: { state: 'pending' } } })
  }
  if (fault === 'provider') {
    f.turn.summary.status = 'attention'
  }
  if (fault === 'failed') {
    f.fact.payload.outcome = 'failed'
  }
  if (fault === 'extra') {
    f.facts.push(f.fact)
  }
  if (fault === 'noFact') {
    f.facts.pop()
  }
  if (fault === 'rejected') {
    f.fact.payload.status = 'rejected'
  }
  if (fault === 'sender') {
    f.message.from_handle = 'other'
  }
  if (fault === 'authority') {
    f.fact.authorityClock = 'execution'
  }
  if (fault === 'receipt') {
    f.message.payload = JSON.stringify({
      taskId: 'task_1',
      dispatchId: 'ctx_1',
      outcome: 'succeeded',
      _orcaLifecycleRejection: {}
    })
  }
  if (fault === 'task') {
    f.task.status = 'dispatched'
  }
  if (fault === 'origin') {
    f.fact.authorityId = 'run_home:other'
  }
  if (fault === 'time') {
    f.fact.homeReceivedAt--
  }
  if (fault === 'revoked') {
    f.dispatch.capability_revoked_at = ''
  }
  if (fault === 'otherTurn') {
    f.turn.turnId = 'other'
  }
  if (fault === 'unknown') {
    f.observation.status = 'unverifiable'
  }
  if (fault === 'changed') {
    f.task.result = '{}'
  }
  if (fault === 'stale') {
    f.message.delivery_contract = 'legacy'
  }
  if (fault === 'error') {
    Object.assign(f.worker, { last_error: 'failed' })
  }
  expect(f.read()?.completionEvidence).toBeUndefined()
})
