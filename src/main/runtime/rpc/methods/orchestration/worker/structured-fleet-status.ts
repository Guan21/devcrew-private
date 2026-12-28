import { parseAgentJournalItemKey } from '../../../../../../shared/agent-session-journal-item-key'
import type { AgentJournalSnapshot } from '../../../../../../shared/agent-session-journal-types'
import { agentSessionProviderHandleChainHead } from '../../../../../../shared/agent-session-provider-handle'
import { mintFleetAgentStatusEvidence } from '../../../../../../shared/orchestration-fleet-agent-status-evidence'
import { parseWorkerTerminalHostScope } from '../../../../../../shared/worker-terminal-host-scope'
import { getStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/structured-agent-session-registry'
import type { OrchestrationDb } from '../../../../orchestration/db'
import { resolveStructuredWorkerAuthority } from '../../../../structured-worker-authority'
import { isStructuredWorkerHandle } from '../../../../structured-worker-identity'

type WorkerRow = ReturnType<OrchestrationDb['listWorkerTerminalResources']>[number]

// The host tombstones the lifecycle row on completion. An idle session still needs a matching provider response.
function currentTurn(
  journal: AgentJournalSnapshot,
  threadId: string,
  fence: number,
  settled: boolean
) {
  const submission = journal.submissions.at(-1)
  if (
    !submission ||
    submission.recovered ||
    submission.fence !== fence ||
    submission.dispatchState !== 'accepted' ||
    !submission.providerItemId
  ) {
    return
  }
  const key = parseAgentJournalItemKey(submission.providerItemId)
  if (key?.provider !== 'codex' || key.ordinal !== 0 || key.threadId !== threadId) {
    return
  }
  const turn = journal.items.findLast((i) => i.body.kind === 'status' && i.body.turnLifecycle)
  if (turn) {
    const lifecycle = turn.body.kind === 'status' && turn.body.turnLifecycle
    if (
      turn.recovered ||
      !lifecycle ||
      lifecycle.turnId !== key.turnId ||
      lifecycle.state !== 'running'
    ) {
      return
    }
    return { item: turn, running: true }
  }
  if (!settled) {
    return
  }
  const item = journal.items.findLast(
    (i) => i.body.kind === 'message' && i.body.role === 'assistant'
  )
  if (!item || item.recovered) {
    return
  }
  const response = parseAgentJournalItemKey(item.itemId)
  if (
    response?.provider === 'codex' &&
    response.threadId === threadId &&
    response.turnId === key.turnId &&
    response.ordinal > 0
  ) {
    return { item, running: false }
  }
  return null
}

export function structuredFleetStatusReader(rows: readonly WorkerRow[], now: number) {
  if (!rows.some((row) => isStructuredWorkerHandle(row.agentTerminalHandle))) {
    return
  }
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return
  }
  const active = new Map(
    host
      .liveSessionStatusSummaries?.()
      .filter((s) => s.hostExecutionOwned && s.agent === 'codex')
      .map((s) => [s.sessionId, s])
  )
  return (row: WorkerRow) => {
    const { resource, agentTerminalHandle, dispatchId, worktreeId } = row
    const settled =
      row.workerState === 'succeeded' &&
      row.workerStage === 'settled' &&
      row.dispatchStatus === 'completed' &&
      row.terminalState === 'reclaimable'
    const running =
      row.workerState === 'ready' &&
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
      parseWorkerTerminalHostScope(resource.host_scope)?.kind !== 'local'
    ) {
      return
    }
    const authority = resolveStructuredWorkerAuthority(agentTerminalHandle, null)
    if (!authority) {
      return
    }
    const { identity, record } = authority
    const { sessionId, paneKey, processIncarnation } = identity
    const { lease } = record
    const summary = active.get(sessionId)
    const link = agentSessionProviderHandleChainHead(record.providerHandleChain)
    if (
      summary?.workspaceId !== worktreeId ||
      identity.agent !== 'codex' ||
      identity.hostScope.kind !== 'local' ||
      identity.worktreeId !== worktreeId ||
      paneKey !== row.paneKey ||
      paneKey !== resource.pane_key ||
      processIncarnation !== resource.process_incarnation ||
      record.provider !== 'codex' ||
      record.sessionId !== sessionId ||
      record.location.workspaceId !== worktreeId ||
      lease.sessionId !== sessionId ||
      lease.claimStatus !== 'live' ||
      lease.handoffStage !== null ||
      !Number.isFinite(lease.leaseDeadlineAt) ||
      lease.leaseDeadlineAt <= now ||
      lease.unreconciled ||
      lease.deathEvidence ||
      !link ||
      link.linkId !== lease.provenHandleLinkId ||
      link.handle.provider !== 'codex' ||
      !host.hasSession(sessionId)
    ) {
      return
    }
    try {
      const journal = host.journalSnapshot(sessionId)
      if (journal.sessionId !== sessionId) {
        return
      }
      const turn = currentTurn(journal, link.handle.threadId, lease.runtimeFence, settled)
      if (!turn || (!turn.running && summary.status !== 'idle')) {
        return
      }
      let observedAt = turn.item.observedAt
      let pendingApproval = false
      let pendingInput = false
      for (const item of journal.items) {
        const { body } = item
        if (
          (body.kind === 'approval' || body.kind === 'question') &&
          body.resolution.state === 'pending'
        ) {
          pendingApproval ||= body.kind === 'approval'
          pendingInput ||= body.kind === 'question'
        }
        if (turn.running && !item.recovered && item.sequence >= turn.item.sequence) {
          observedAt = Math.max(observedAt, item.observedAt)
        }
      }
      if (!Number.isSafeInteger(observedAt) || observedAt <= 0) {
        return
      }
      const evidence = mintFleetAgentStatusEvidence(
        {
          state: pendingApproval || pendingInput ? 'blocked' : turn.running ? 'working' : 'done',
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
      return { evidence, pendingApproval, pendingInput }
    } catch {
      // A detached or unreadable journal cannot supply current evidence.
      return null
    }
  }
}
