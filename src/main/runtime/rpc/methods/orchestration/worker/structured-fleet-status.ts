import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '../../../../../../shared/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session-journal-types'
import { agentSessionProviderHandleChainHead } from '../../../../../../shared/agent-session-provider-handle'
import { mintFleetAgentStatusEvidence } from '../../../../../../shared/orchestration-fleet-agent-status-evidence'
import { parseWorkerTerminalHostScope } from '../../../../../../shared/worker-terminal-host-scope'
import { codexJournalPromptIdPart } from '../../../../../codex/codex-prompt-registry-bounds'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { OrchestrationDb } from '../../../../orchestration/db'
import { resolveStructuredWorkerAuthority } from '../../../../structured-worker-authority'
import { isStructuredWorkerHandle } from '../../../../structured-worker-identity'

type WorkerRow = ReturnType<OrchestrationDb['listWorkerTerminalResources']>[number]

function activeSessions() {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  try {
    const summaries = new Map(
      host
        .liveSessionStatusSummaries()
        .filter((s) => s.hostExecutionOwned && s.agent === 'codex')
        .map((s) => [s.sessionId, s])
    )
    return { host, summaries }
  } catch {
    return null
  }
}

export function readStructuredCodexTurn(
  handle: string,
  workspaceId: string,
  now: number,
  active = activeSessions()
) {
  const authority = resolveStructuredWorkerAuthority(handle, null)
  if (!active || !authority) {
    return
  }
  const { identity, record } = authority
  const { sessionId } = identity
  const { lease } = record
  const summary = active.summaries.get(sessionId)
  const link = agentSessionProviderHandleChainHead(record.providerHandleChain)
  if (
    summary?.workspaceId !== workspaceId ||
    identity.agent !== 'codex' ||
    identity.hostScope.kind !== 'local' ||
    identity.worktreeId !== workspaceId ||
    record.provider !== 'codex' ||
    record.sessionId !== sessionId ||
    record.location.workspaceId !== workspaceId ||
    lease.sessionId !== sessionId ||
    lease.claimStatus !== 'live' ||
    lease.handoffStage !== null ||
    !Number.isSafeInteger(lease.leaseDeadlineAt) ||
    lease.leaseDeadlineAt <= now ||
    !Number.isSafeInteger(lease.lastRenewedAt) ||
    lease.lastRenewedAt > now ||
    lease.unreconciled ||
    lease.deathEvidence ||
    lease.settlementRetryRequired ||
    !lease.ownerProcess ||
    lease.ownerProcess.hostId !== record.location.executionHostId ||
    !lease.reservedSpawnToken ||
    lease.ownerProcess.spawnToken !== lease.reservedSpawnToken ||
    !link ||
    link.linkId !== lease.provenHandleLinkId ||
    link.mintedAtFence !== lease.runtimeFence ||
    link.handle.provider !== 'codex' ||
    summary.providerSession?.id !== link.handle.threadId ||
    summary.rewindBlockedReason
  ) {
    return
  }
  try {
    if (!active.host.ownsProviderSession(sessionId, lease.runtimeFence)) {
      return
    }
    const journal = active.host.journalSnapshot(sessionId)
    const submission = journal.submissions.at(-1)
    if (
      journal.sessionId !== sessionId ||
      !submission ||
      submission.recovered ||
      submission.fence !== lease.runtimeFence ||
      submission.dispatchState !== 'accepted' ||
      !submission.providerItemId
    ) {
      return
    }
    const key = parseAgentJournalItemKey(submission.providerItemId)
    if (
      key?.provider !== 'codex' ||
      key.ordinal !== 0 ||
      !key.turnId ||
      key.threadId !== link.handle.threadId
    ) {
      return
    }
    return { identity, record, journal, threadId: key.threadId, turnId: key.turnId, summary }
  } catch {
    // A detached or unreadable journal cannot supply current evidence.
    return undefined
  }
}

type CodexTurn = NonNullable<ReturnType<typeof readStructuredCodexTurn>>

function currentTurn({ journal, threadId, turnId, summary }: CodexTurn, settled: boolean) {
  const turn = journal.items.findLast((i) => i.body.kind === 'status' && i.body.turnLifecycle)
  if (turn) {
    const lifecycle = turn.body.kind === 'status' && turn.body.turnLifecycle
    const source = agentJournalItemKey({
      provider: 'legacy',
      agent: 'codex',
      sessionId: journal.sessionId,
      recordId: `turn-lifecycle:${turnId}`
    })
    if (
      turn.recovered ||
      turn.itemId !== source ||
      !lifecycle ||
      lifecycle.turnId !== turnId ||
      lifecycle.state !== 'running' ||
      (summary.status !== 'working' && summary.status !== 'attention')
    ) {
      return
    }
    return { item: turn, running: true }
  }
  // Codex tombstones the lifecycle row at turn end; idle alone cannot attest a response.
  if (!settled || summary.status !== 'idle') {
    return
  }
  const item = journal.items.findLast(
    (i) => i.body.kind === 'message' && i.body.role === 'assistant'
  )
  if (item && !item.recovered && matchesResponse(item, threadId, turnId)) {
    return { item, running: false }
  }
  return null
}

function matchesResponse(item: AgentJournalRenderItem, threadId: string, turnId: string) {
  const key = parseAgentJournalItemKey(item.itemId)
  return (
    key?.provider === 'codex' &&
    key.threadId === threadId &&
    key.turnId === turnId &&
    key.ordinal > 0
  )
}

export function structuredFleetStatusReader(
  rows: readonly WorkerRow[],
  now: number,
  runtimeId?: string
) {
  if (!runtimeId || !rows.some((row) => isStructuredWorkerHandle(row.agentTerminalHandle))) {
    return
  }
  const active = activeSessions()
  if (!active) {
    return
  }
  return (row: WorkerRow) => {
    const { resource, agentTerminalHandle, dispatchId, worktreeId } = row
    const settled =
      row.workerState === 'succeeded' &&
      row.workerStage === 'settled' &&
      row.dispatchStatus === 'completed' &&
      row.terminalState === 'reclaimable'
    const running =
      row.workerState === 'ready' &&
      row.workerStage === 'input_accepted' &&
      row.dispatchStatus === 'dispatched' &&
      row.terminalState === 'active'
    if (
      !resource ||
      !agentTerminalHandle ||
      !worktreeId ||
      !(running || settled) ||
      resource.owner_dispatch_id !== dispatchId ||
      resource.origin_dispatch_id !== dispatchId ||
      resource.ownership_state !== 'owned' ||
      resource.release_state !== 'not_requested' ||
      resource.terminal_handle !== agentTerminalHandle ||
      resource.worktree_id !== worktreeId ||
      resource.endpoint_id !== runtimeId ||
      parseWorkerTerminalHostScope(resource.host_scope)?.kind !== 'local'
    ) {
      return
    }
    const source = readStructuredCodexTurn(agentTerminalHandle, worktreeId, now, active)
    if (!source) {
      return
    }
    const {
      identity: { sessionId, paneKey, processIncarnation },
      threadId,
      turnId,
      journal
    } = source
    if (
      paneKey !== row.paneKey ||
      paneKey !== resource.pane_key ||
      processIncarnation !== resource.process_incarnation ||
      processIncarnation !== resource.endpoint_incarnation
    ) {
      return
    }
    const turn = currentTurn(source, settled)
    let observedAt = turn?.item.observedAt ?? 0
    let pendingApproval = false
    let pendingInput = false
    const promptPrefix = `codex-prompt:${codexJournalPromptIdPart(threadId)}:`
    for (const item of journal.items) {
      const { body } = item
      if (item.recovered) {
        continue
      }
      if (body.kind === 'approval' || body.kind === 'question') {
        const key = parseAgentJournalItemKey(item.itemId)
        if (
          key?.provider === 'orca' &&
          key.clientMessageId.startsWith(promptPrefix) &&
          body.resolution.state === 'pending'
        ) {
          pendingApproval ||= body.kind === 'approval'
          pendingInput ||= body.kind === 'question'
        }
      }
      if (
        turn?.running &&
        item.sequence > turn.item.sequence &&
        matchesResponse(item, threadId, turnId)
      ) {
        observedAt = Math.max(observedAt, item.observedAt)
      }
    }
    const pending = pendingApproval || pendingInput
    const attention = { sessionId, pendingApproval, pendingInput }
    if (
      !turn ||
      !Number.isSafeInteger(observedAt) ||
      observedAt <= 0 ||
      (source.summary.status === 'attention') !== pending
    ) {
      return pending ? { ...attention, evidence: undefined } : undefined
    }
    const evidence = mintFleetAgentStatusEvidence(
      {
        state: pending ? 'blocked' : turn.running ? 'working' : 'done',
        agentType: 'codex',
        prompt: '',
        connectionId: null,
        worktreeId,
        paneKey,
        receivedAt: observedAt,
        evidenceObservedAt: observedAt,
        stateStartedAt: turn.item.observedAt
      },
      {
        kind: 'worker',
        dispatchId,
        terminalHandle: agentTerminalHandle,
        paneKey,
        processIncarnation
      }
    )
    return { ...attention, evidence }
  }
}
