import { agentSessionJournalCloseRetries } from '../agent-session-journal/journal-close-retry'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import { attachJournal } from './structured-agent-session-attach'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'
import {
  retryUnexpectedExitSettlement,
  type StructuredAgentSessionUnexpectedExitContext
} from './structured-agent-session-unexpected-exit'

export async function retryPendingStructuredAgentSessionSettlement(input: {
  deps: StructuredAgentSessionHostDeps
  sessions: Map<string, StructuredAgentSessionHostSession>
  sessionId: string
  params: AgentSessionAttachParams
  now: () => number
}): Promise<boolean> {
  const record = input.deps.store.getRecord(input.sessionId)
  if (!record?.lease.settlementRetryRequired || !record.lease.settlementRetryId) {
    return true
  }
  const current = input.sessions.get(input.sessionId)
  if (current) {
    return retryLoadedStructuredAgentSessionSettlement({ ...input, session: current })
  }
  let opened
  try {
    opened = await attachJournal({
      record,
      params: input.params,
      journalRoot: input.deps.journalRoot,
      adapter: input.deps.adapter
    })
  } catch (error) {
    input.deps.onEventSinkError?.({ sessionId: input.sessionId, error })
    return false
  }
  // This transient journal never enters the host session map, even on a stale-fence refusal.
  try {
    const session = input.sessions.get(input.sessionId) ?? {
      journal: opened.journal,
      fence: record.lease.runtimeFence,
      acquisitionGeneration: null
    }
    return await retryLoadedStructuredAgentSessionSettlement({ ...input, session })
  } finally {
    await agentSessionJournalCloseRetries.closeOrRetain(opened.journal)
  }
}

export async function retryLoadedStructuredAgentSessionSettlement(input: {
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'onEventSinkError'>
  sessionId: string
  session: Pick<StructuredAgentSessionHostSession, 'journal' | 'fence' | 'acquisitionGeneration'>
  now: () => number
}): Promise<boolean> {
  const record = input.deps.store.getRecord(input.sessionId)
  if (!record?.lease.settlementRetryRequired || !record.lease.settlementRetryId) {
    return true
  }
  const retrySession = input.session
  retrySession.fence = record.lease.runtimeFence
  const context: Pick<StructuredAgentSessionUnexpectedExitContext, 'onBarrierError'> = {
    onBarrierError: (id, error) => input.deps.onEventSinkError?.({ sessionId: id, error })
  }
  const ok = await retryUnexpectedExitSettlement({
    context,
    event: {
      type: 'ended',
      sessionId: input.sessionId,
      reason: record.lease.deathEvidence?.detail ?? 'provider exited',
      cause: 'unexpected-exit',
      fence: record.lease.runtimeFence,
      acquisitionGeneration: retrySession.acquisitionGeneration ?? 'recovery'
    },
    session: retrySession,
    stableSettlementId: record.lease.settlementRetryId
  })
  if (!ok) {
    return false
  }
  try {
    await input.deps.store.transitionHandoff(input.sessionId, (latest) => {
      if (
        latest.lease.runtimeFence !== record.lease.runtimeFence ||
        !latest.lease.settlementRetryRequired
      ) {
        throw new Error('agent_session_checkpoint_stale')
      }
      // A dead-TUI retry still needs its stopped-owner stage; recovery-only stages end here.
      const preserveHandoff = latest.lease.handoffStage === 'old-owner-stopped'
      return {
        ...latest,
        lease: {
          ...latest.lease,
          handoffStage: preserveHandoff ? latest.lease.handoffStage : null,
          handoffOperationId: preserveHandoff ? latest.lease.handoffOperationId : null,
          settlementRetryRequired: undefined,
          settlementRetryId: undefined,
          lastRenewedAt: input.now()
        }
      }
    })
    return true
  } catch (error) {
    input.deps.onEventSinkError?.({ sessionId: input.sessionId, error })
    return false
  }
}
