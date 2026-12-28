import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../../../shared/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session-journal-types'
import { AGENT_STATUS_STALE_AFTER_MS } from '../../../../../../shared/agent-status-types'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../structured-worker-identity'
import { projectFleetWorker } from './worker-observation'
import { projectWorkerFleet } from './worker-list-projection'

const sessionId = 'structured-qa'
const handle = mintStructuredWorkerHandle()
const paneKey = mintStructuredWorkerPaneKey(sessionId)
const processIncarnation = structuredWorkerProcessIncarnation(sessionId)
const location = {
  executionHostId: 'local',
  workspaceId: 'qa-target',
  workspaceKind: 'git-worktree',
  wslDistro: null as string | null
}
const hostScope = { kind: 'local', hostId: 'local' } as const
const runtime = {
  getRuntimeId: () => 'runtime-1',
  getOrchestrationFleetAgentStatusSnapshot: () => []
} as unknown as OrcaRuntimeService
const turnId = 'turn-1'
const now = Date.now()

function fixture() {
  const lease = {
    sessionId,
    claimStatus: 'live',
    runtimeKind: 'native',
    runtimeFence: 2,
    ownerProcess: { hostId: 'local', pid: 42, spawnToken: 'test-token' },
    reservedSpawnToken: 'test-token',
    lastRenewedAt: now - 1,
    leaseDeadlineAt: now + 120000,
    provenHandleLinkId: 'active-link',
    handoffStage: null as string | null,
    unreconciled: false
  }
  const record = {
    sessionId,
    provider: 'codex',
    providerHandleChain: [
      {
        linkId: 'active-link',
        mintedAtFence: 2,
        handle: { provider: 'codex', threadId: 'thread-1' }
      }
    ],
    lease,
    location: { ...location }
  }
  const summary = {
    sessionId,
    workspaceId: location.workspaceId,
    agent: 'codex',
    status: 'working',
    updatedAt: now,
    hostExecutionOwned: true,
    providerSession: { key: 'session_id', id: 'thread-1' },
    latestPrompt: 'private text',
    model: 'not model evidence'
  }
  const turn: AgentJournalRenderItem = {
    itemId: agentJournalItemKey({
      provider: 'legacy',
      agent: 'codex',
      sessionId,
      recordId: `turn-lifecycle:${turnId}`
    }),
    observedAt: now,
    revision: 1,
    sequence: 1,
    body: { kind: 'status', text: 'Running', turnLifecycle: { turnId, state: 'running' } }
  }
  const submission = {
    dispatchState: 'accepted',
    fence: 2,
    providerItemId: agentJournalItemKey({
      provider: 'codex',
      threadId: 'thread-1',
      turnId,
      ordinal: 0
    }),
    recovered: false
  }
  const journal = { sessionId, items: [turn], submissions: [submission] }
  const host = {
    deps: { store: { getRecord: () => record } },
    hasSession: () => true,
    ownsProviderSession: (id: string, fence: number) => id === sessionId && fence === 2,
    liveSessionStatusSummaries: () => [summary],
    journalSnapshot: vi.fn(() => journal)
  }
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  const resource = {
    id: 'res_1',
    owner_dispatch_id: 'ctx_1',
    origin_dispatch_id: 'ctx_1',
    terminal_handle: handle,
    pane_key: paneKey,
    worktree_id: location.workspaceId,
    process_incarnation: processIncarnation,
    endpoint_id: 'runtime-1',
    endpoint_incarnation: processIncarnation,
    ownership_state: 'owned',
    release_state: 'not_requested',
    host_scope: JSON.stringify(hostScope)
  }
  const row = {
    dispatchId: 'ctx_1',
    taskId: 'task_1',
    runId: 'run_1',
    parentTaskId: null,
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    workerStage: 'input_accepted',
    agentTerminalHandle: handle,
    paneKey,
    worktreeId: location.workspaceId,
    terminalState: 'active',
    resource,
    pendingInput: false,
    pendingApproval: false
  }
  const db = {
    listWorkerTerminalResources: () => [row],
    getWorkerAttentionFactsForDispatches: () => new Map()
  } as unknown as OrchestrationDb
  const project = () => projectFleetWorker(runtime, db, row.dispatchId)
  const list = () =>
    projectWorkerFleet({
      rows: db.listWorkerTerminalResources(),
      runtimeId: 'runtime-1',
      attentionFacts: new Map(),
      statuses: [],
      limit: 10,
      now,
      completeProjection: true
    }).workers[0]
  function prompt(kind: 'approval' | 'question') {
    const common = {
      options: [],
      resolution: {
        state: 'pending' as const,
        selectedOptionId: null,
        resolvedAt: null,
        resolvedBy: null
      }
    }
    summary.status = 'attention'
    journal.items.push({
      itemId: agentJournalItemKey({
        provider: 'orca',
        clientMessageId: 'codex-prompt:thread-1:request'
      }),
      sequence: 2,
      revision: 1,
      observedAt: now,
      body:
        kind === 'approval'
          ? { ...common, kind, title: 'private text', detail: null }
          : { ...common, kind, question: 'private text' }
    })
  }
  return {
    project,
    list,
    host,
    lease,
    record,
    resource,
    row,
    turn,
    journal,
    submission,
    summary,
    prompt
  }
}
describe('structured Codex fleet status', () => {
  beforeEach(() => {
    structuredWorkerIdentities.register({
      handle,
      paneKey,
      sessionId,
      processIncarnation,
      agent: 'codex',
      hostScope,
      worktreeId: location.workspaceId
    })
  })
  afterEach(() => {
    structuredWorkerIdentities.forget(handle)
    setStructuredAgentSessionHost(null)
  })
  it('reports a live active provider turn without a PTY hook on both surfaces', () => {
    const f = fixture()
    const v = f.project()
    expect(v).toEqual(f.list())
    expect(v).toMatchObject({
      liveness: { verdict: 'live', observedAt: now },
      stage: { activity: 'working' },
      attention: { requiresAction: false },
      outcome: 'in_progress'
    })
    expect(JSON.stringify(v)).not.toContain('private text')
    expect(JSON.stringify(v)).not.toContain('not model evidence')
  })
  it.each([
    ['approval', 'approval'],
    ['question', 'input']
  ] as const)('marks %s as requiring human action', (kind, category) => {
    const f = fixture()
    f.prompt(kind)
    expect(f.project()).toMatchObject({
      liveness: { verdict: 'live' },
      stage: { activity: 'blocked' },
      attention: { requiresAction: true, categories: [category] }
    })
    expect(f.list()).toEqual(f.project())
  })
  it.each([
    ['unavailable host', () => setStructuredAgentSessionHost(null)],
    [
      'previous runtime',
      (f) => {
        f.resource.endpoint_id = 'old-runtime'
      }
    ],
    [
      'wrong endpoint',
      (f) => {
        f.resource.endpoint_incarnation = 'old-incarnation'
      }
    ],
    [
      'no active host fence',
      (f) => {
        f.host.ownsProviderSession = () => false
      }
    ],
    [
      'wrong host process',
      (f) => {
        f.lease.ownerProcess.hostId = 'remote'
      }
    ],
    [
      'wrong spawn',
      (f) => {
        f.lease.ownerProcess.spawnToken = 'other'
      }
    ],
    [
      'stale provider link',
      (f) => {
        f.record.providerHandleChain[0].mintedAtFence = 1
      }
    ],
    [
      'another provider thread',
      (f) => {
        f.summary.providerSession.id = 'other'
      }
    ],
    [
      'unrelated lifecycle source',
      (f) => {
        f.turn.itemId = 'other'
      }
    ],
    [
      'idle with running row',
      (f) => {
        f.summary.status = 'idle'
      }
    ],
    [
      'not yet accepted',
      (f) => {
        f.row.workerStage = 'dispatch_input'
      }
    ],
    [
      'not owned',
      (f) => {
        f.summary.hostExecutionOwned = false
      }
    ],
    [
      'read failure',
      (f) => {
        f.host.journalSnapshot.mockImplementation(() => {
          throw new Error('unavailable')
        })
      }
    ],
    [
      'another workspace',
      (f) => {
        f.record.location.workspaceId = 'other'
      }
    ],
    [
      'another handle',
      (f) => {
        f.resource.terminal_handle = 'other'
      }
    ],
    [
      'another pane',
      (f) => {
        f.resource.pane_key = 'other'
      }
    ],
    [
      'another owner',
      (f) => {
        f.resource.owner_dispatch_id = 'ctx_other'
      }
    ],
    [
      'old incarnation',
      (f) => {
        f.resource.process_incarnation = 'structured:old'
      }
    ],
    [
      'WSL',
      (f) => {
        f.record.location.wslDistro = 'Ubuntu'
      }
    ],
    [
      'SSH resource',
      (f) => {
        f.resource.host_scope = JSON.stringify({ kind: 'ssh', targetId: 'remote' })
      }
    ],
    [
      'released lease',
      (f) => {
        f.lease.claimStatus = 'released'
      }
    ],
    [
      'unreconciled lease',
      (f) => {
        f.lease.unreconciled = true
      }
    ],
    [
      'handoff',
      (f) => {
        f.lease.handoffStage = 'preparing'
      }
    ],
    [
      'expired owner proof',
      (f) => {
        f.lease.leaseDeadlineAt = now - 1
      }
    ],
    [
      'different provider link',
      (f) => {
        f.lease.provenHandleLinkId = 'other'
      }
    ],
    [
      'wrong fence',
      (f) => {
        f.submission.fence = 1
      }
    ],
    [
      'unacknowledged send',
      (f) => {
        f.submission.dispatchState = 'pending'
      }
    ],
    [
      'recovered submission',
      (f) => {
        f.submission.recovered = true
      }
    ],
    [
      'replayed turn',
      (f) => {
        f.turn.recovered = true
      }
    ],
    [
      'unrelated turn',
      (f) => {
        f.submission.providerItemId = 'codex:thread-1:another:0'
      }
    ],
    [
      'ready without a provider event',
      (f) => {
        f.journal.items = []
      }
    ]
  ] as [string, (f: ReturnType<typeof fixture>) => void][])(
    'does not promote %s to live',
    (_name, change) => {
      const f = fixture()
      change(f)
      expect(f.project()?.liveness.verdict).toBe('unverifiable')
    }
  )
  it('keeps an accepted provider turn observable while the dispatch settles', () => {
    const f = fixture()
    Object.assign(f.row, {
      workerState: 'succeeded',
      workerStage: 'settled',
      dispatchStatus: 'completed',
      terminalState: 'reclaimable'
    })
    expect(f.project()).toMatchObject({
      liveness: { verdict: 'live' },
      stage: { activity: 'working' },
      attention: { requiresAction: false }
    })
    f.summary.status = 'idle'
    f.journal.items = []
    expect(f.project()?.liveness.verdict).toBe('unverifiable')
    f.journal.items.push({
      itemId: agentJournalItemKey({ provider: 'codex', threadId: 'thread-1', turnId, ordinal: 1 }),
      observedAt: now,
      sequence: 2,
      revision: 1,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Result' }] }
    })
    expect(f.project()).toMatchObject({
      liveness: { verdict: 'live' },
      stage: { activity: 'done' },
      attention: { requiresAction: false, categories: ['root_completion'] }
    })
    f.journal.items[0].recovered = true
    expect(f.project()?.liveness.verdict).toBe('unverifiable')
  })
  it('does not treat completion of a turn as a worker report', () => {
    const f = fixture()
    f.summary.status = 'idle'
    f.journal.items = [
      {
        itemId: agentJournalItemKey({
          provider: 'codex',
          threadId: 'thread-1',
          turnId,
          ordinal: 1
        }),
        observedAt: now,
        sequence: 2,
        revision: 1,
        body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Result' }] }
      }
    ]
    expect(f.project()).toMatchObject({
      liveness: { verdict: 'unverifiable' },
      outcome: 'in_progress'
    })
  })
  it('rejects mismatched thread and workspace provenance', () => {
    const f = fixture()
    f.submission.providerItemId = 'codex:unrelated:turn-1:0'
    expect(f.project()?.liveness.verdict).toBe('unverifiable')
    f.submission.providerItemId = 'codex:thread-1:turn-1:0'
    f.summary.workspaceId = 'unrelated'
    expect(f.project()?.liveness.verdict).toBe('unverifiable')
  })

  it('does not turn a poll into fresh evidence', () => {
    const f = fixture()
    const old = now - AGENT_STATUS_STALE_AFTER_MS - 100
    f.turn.observedAt = old
    f.summary.updatedAt = old
    expect(f.project()?.liveness).toMatchObject({
      verdict: 'unverifiable',
      reason: 'stale_status',
      observedAt: old
    })
  })
  it('does not renew a stale running turn with another thread’s journal traffic', () => {
    const f = fixture()
    f.turn.observedAt = now - AGENT_STATUS_STALE_AFTER_MS - 1
    f.journal.items.push({
      ...f.turn,
      sequence: 2,
      observedAt: now,
      itemId: agentJournalItemKey({ provider: 'codex', threadId: 'other', turnId, ordinal: 1 }),
      body: { kind: 'message', role: 'assistant', blocks: [] }
    })
    expect(f.list().liveness).toMatchObject({ verdict: 'unverifiable', reason: 'stale_status' })
  })
  it('keeps pending approval visible when the turn row is gone, without attesting liveness', () => {
    const f = fixture()
    f.prompt('approval')
    f.journal.items.shift()
    expect(f.list()).toMatchObject({
      liveness: { verdict: 'unverifiable' },
      attention: { requiresAction: true, categories: expect.arrayContaining(['approval']) }
    })
  })
})
