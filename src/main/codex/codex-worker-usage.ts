import { tapReceipt } from './codex-tap-receipt'
import { parseAgentJournalItemKey } from '../../shared/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../shared/agent-session-journal-types'
import { readCodexThreadId, readCodexTurnId } from './codex-structured-thread-facts'

// Only the app-server connection owned by this new session supplies model and usage.
// Loss of the process-local record (including after restart) withdraws the proof.
const sessions = new Map<string, CodexWorkerUsage>()

export class CodexWorkerUsage {
  private threadId?: string
  private turnId?: string
  private acceptedTurn?: string
  private outputTokens = 0
  private completed = false
  private invalid = false
  private actualModel?: string
  private cwd?: string
  private test?: ReturnType<typeof tapReceipt>
  private duplicateTest = false

  constructor(
    readonly dispatchId: string,
    readonly model: string | undefined
  ) {}

  open(threadId: string, model: string | undefined, provider: string | undefined, cwd?: string) {
    if (
      this.threadId ||
      provider !== 'openai' ||
      !model ||
      !/^[A-Za-z0-9._-]{1,128}$/.test(model) ||
      (this.model && model !== this.model)
    ) {
      this.invalid = true
      if (!this.model) {
        return
      }
      throw new Error('Codex did not confirm the required worker model on a fresh thread.')
    }
    this.threadId = threadId
    this.actualModel = model
    this.cwd = cwd
  }

  checkTurnModel(override: string | undefined) {
    if (override !== undefined && override !== this.actualModel) {
      this.invalid = true
    }
  }

  accept(dispatchId: string, submission: AgentJournalSubmission) {
    const item = submission.providerItemId && parseAgentJournalItemKey(submission.providerItemId)
    if (
      !item ||
      item.provider !== 'codex' ||
      item.ordinal !== 0 ||
      item.threadId !== this.threadId ||
      dispatchId !== this.dispatchId ||
      submission.dispatchState !== 'accepted' ||
      submission.recovered ||
      this.acceptedTurn
    ) {
      this.invalid = true
      return
    }
    this.acceptedTurn = item.turnId
  }

  observe(method: string, params: unknown) {
    if (
      method === 'item/completed' &&
      !this.invalid &&
      this.turnId &&
      !this.completed &&
      readCodexThreadId(params) === this.threadId &&
      readCodexTurnId(params) === this.turnId
    ) {
      const result = tapReceipt((params as { item?: unknown }).item, this.cwd)
      if (result) {
        if (this.test) {
          this.duplicateTest = true
        }
        this.test = result
      }
      return
    }
    if (method === 'model/rerouted') {
      this.invalid = true
      return
    }
    if (
      this.invalid ||
      !['turn/started', 'thread/tokenUsage/updated', 'turn/completed'].includes(method)
    ) {
      return
    }
    const turn = readCodexTurnId(params)
    if (
      !turn ||
      turn.length > 128 ||
      !this.threadId ||
      readCodexThreadId(params) !== this.threadId ||
      (this.turnId && turn !== this.turnId)
    ) {
      this.invalid = true
      return
    }
    const event = params as {
      turn?: { status?: string; error?: unknown }
      tokenUsage?: { total?: { outputTokens?: number } }
    }
    if (method === 'turn/started') {
      if (this.turnId || event.turn?.status !== 'inProgress') {
        this.invalid = true
      }
      this.turnId = turn
    } else if (this.turnId !== turn || this.completed) {
      this.invalid = true
    } else if (method === 'thread/tokenUsage/updated') {
      const count = event.tokenUsage?.total?.outputTokens
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < this.outputTokens) {
        this.invalid = true
        return
      }
      this.outputTokens = count
    } else {
      this.completed =
        event.turn?.status === 'completed' && !event.turn.error && this.outputTokens > 0
      this.invalid = !this.completed
    }
  }

  receipt(dispatchId: string) {
    if (
      this.invalid ||
      !this.completed ||
      !this.actualModel ||
      !this.turnId ||
      this.turnId !== this.acceptedTurn ||
      dispatchId !== this.dispatchId
    ) {
      return undefined
    }
    return {
      source: 'codex_app_server' as const,
      agent: 'codex' as const,
      dispatchId,
      model: this.actualModel,
      ...(this.test && !this.duplicateTest ? { test: this.test } : {}),
      turnId: this.turnId,
      outputTokens: this.outputTokens
    }
  }
}

export function trackCodexWorkerUsage(
  sessionId: string,
  dispatchId: string,
  model: string | undefined
) {
  if (sessions.has(sessionId)) {
    throw new Error('A worker must use a fresh session.')
  }
  if (sessions.size >= 1024) {
    sessions.delete(sessions.keys().next().value!)
  }
  sessions.set(sessionId, new CodexWorkerUsage(dispatchId, model))
}

export function codexWorkerUsage(sessionId: string) {
  return sessions.get(sessionId)
}
