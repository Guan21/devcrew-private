import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'
import type {
  SessionNativeCompletionEvent,
  SessionNativeCompletionSource
} from './session-native-attempt-completion'
import { readCodexThreadId, readCodexTurnId } from '../codex/codex-structured-thread-facts'
import { readCodexThreadItem } from '../codex/codex-thread-item-identity'

type Observed = { method: string; params: Record<string, unknown>; at: number }
export type SessionNativeStructuredFailureReason =
  | 'STRUCTURED_TRANSPORT_INVALIDATED'
  | 'STRUCTURED_PROVIDER_EXITED'
  | 'STRUCTURED_PROVIDER_ERROR'
  | 'STRUCTURED_PROVIDER_RECOVERY_TIMEOUT'
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

export function hasConsistentSessionNativeProviderIds(payload: unknown): boolean {
  const value = record(payload)
  if (!value) {
    return false
  }
  for (const [flat, nested] of [
    ['threadId', 'thread'],
    ['turnId', 'turn']
  ]) {
    const outer = value[flat],
      inner = record(value[nested])?.id
    if (
      [outer, inner].some(
        (id) => id !== undefined && (typeof id !== 'string' || id.length === 0 || id.length > 512)
      )
    ) {
      return false
    }
    if (outer !== undefined && inner !== undefined && outer !== inner) {
      return false
    }
  }
  return true
}

// This source observes one owned connection; it never accepts reporter-supplied attempt IDs.
export function createSessionNativeStructuredCompletion(d: {
  identity: SessionNativeAttemptIdentity
  live(): boolean
  invalidate(reason?: SessionNativeStructuredFailureReason): void
  recordProviderErrorEvidence?(evidence: object): void
}) {
  let threadId: string | undefined,
    turnId: string | undefined,
    startedAt = 0
  let retainedBytes = 0,
    eventCount = 0
  let terminal: SessionNativeCompletionEvent | undefined
  let recovery: ReturnType<typeof setTimeout> | undefined
  const clearRecovery = () => {
    clearTimeout(recovery)
    recovery = undefined
  }
  const pending: Observed[] = []
  const messages = new Map<string, string>()
  const listeners = new Set<(event: SessionNativeCompletionEvent) => void>()
  const deny = () => {
    clearRecovery()
    d.invalidate()
    pending.length = 0
    listeners.clear()
    messages.clear()
  }
  function consume(event: Observed) {
    if (!d.live()) {
      return
    }
    const actualTurn = readCodexTurnId(event.params)
    if (readCodexThreadId(event.params) !== threadId || actualTurn !== turnId) {
      deny()
      return
    }
    if (event.method === 'error') {
      if (terminal) {
        return
      }
      const error = record(event.params.error),
        willRetry = event.params.willRetry
      if (
        !error ||
        typeof error.message !== 'string' ||
        !error.message.trim() ||
        typeof willRetry !== 'boolean'
      ) {
        deny()
        return
      }
      try {
        d.recordProviderErrorEvidence?.({
          classification: willRetry ? 'retryable' : 'nonretryable',
          willRetry,
          providerThreadId: threadId,
          providerTurnId: turnId,
          observedAt: event.at
        })
      } catch {
        deny()
        return
      }
      if (!willRetry) {
        d.invalidate('STRUCTURED_PROVIDER_ERROR')
      } else if (!recovery) {
        // Only a validated provider retry opens this fixed local recovery interval.
        recovery = setTimeout(() => {
          if (!terminal && d.live()) {
            d.invalidate('STRUCTURED_PROVIDER_RECOVERY_TIMEOUT')
          }
        }, 30_000)
        recovery.unref?.()
      }
      return
    }
    if (event.method === 'turn/started') {
      return
    }
    if (event.method === 'item/completed') {
      const item = readCodexThreadItem(event.params.item)
      if (!item || !item.id) {
        deny()
        return
      }
      if (item.type !== 'agentMessage') {
        return
      }
      if (typeof item.text !== 'string' || Buffer.byteLength(item.text, 'utf8') > 16_384) {
        deny()
        return
      }
      const previous = messages.get(item.id)
      if (
        (previous !== undefined && previous !== item.text) ||
        (terminal && previous === undefined)
      ) {
        deny()
        return
      }
      messages.set(item.id, item.text)
      if (Buffer.byteLength([...messages.values()].join('\n'), 'utf8') > 16_384) {
        deny()
      }
      return
    }
    const status = record(event.params.turn)?.status
    if (status !== 'completed' && status !== 'failed') {
      deny()
      return
    }
    if (status === 'completed' && messages.size === 0) {
      deny()
      return
    }
    const error = record(record(event.params.turn)?.error)?.message
    const result = messages.size
      ? [...messages.values()].join('\n')
      : status === 'failed' && typeof error === 'string'
        ? error
        : ''
    if ((!messages.size && !result) || Buffer.byteLength(result, 'utf8') > 16_384) {
      deny()
      return
    }
    const terminalState = status === 'completed' ? 'succeeded' : 'failed'
    if (terminal) {
      if (terminal.result !== result || terminal.terminalState !== terminalState) {
        deny()
      }
      return
    }
    clearRecovery()
    terminal = {
      ...d.identity,
      provider: 'codex',
      providerSessionId: threadId!,
      providerThreadId: threadId!,
      providerTurnId: turnId!,
      event: 'turn/completed',
      source: 'main-owned-provider',
      terminalState,
      result,
      observedAt: event.at
    }
    for (const listener of listeners) {
      if (!d.live()) {
        break
      }
      try {
        listener({ ...terminal })
      } catch {
        deny()
        break
      }
    }
  }
  return {
    observe(method: string, params: unknown, at: number) {
      if (
        !['turn/started', 'item/completed', 'turn/completed', 'error'].includes(method) ||
        !d.live()
      ) {
        return
      }
      const value = record(params)
      if (
        !value ||
        !hasConsistentSessionNativeProviderIds(value) ||
        !readCodexThreadId(value) ||
        !readCodexTurnId(value)
      ) {
        deny()
        return
      }
      let serialized: string
      try {
        serialized = JSON.stringify(value)
      } catch {
        deny()
        return
      }
      retainedBytes += Buffer.byteLength(serialized, 'utf8')
      if (++eventCount > 128 || retainedBytes > 65_536) {
        deny()
        return
      }
      const event = { method, params: JSON.parse(serialized) as Record<string, unknown>, at }
      if (turnId) {
        consume(event)
      } else {
        pending.push(event)
      }
    },
    bindTurn(thread: string, turn: string, at: number) {
      threadId = thread
      turnId = turn
      // All timestamps are Main receipt/write observations, not a provider remote clock.
      startedAt = at
      for (const event of pending.splice(0)) {
        consume(event)
      }
    },
    source: {
      bind(identity) {
        if (
          !d.live() ||
          !threadId ||
          !turnId ||
          Object.entries(d.identity).some(
            ([key, value]) => identity[key as keyof typeof identity] !== value
          )
        ) {
          return null
        }
        return {
          provider: 'codex',
          providerSessionId: threadId,
          providerThreadId: threadId,
          providerTurnId: turnId,
          startedAt,
          subscribe(listener) {
            if (!d.live()) {
              return () => {}
            }
            listeners.add(listener)
            if (terminal) {
              try {
                listener({ ...terminal })
              } catch {
                deny()
              }
            }
            return () => {
              listeners.delete(listener)
            }
          }
        }
      }
    } satisfies SessionNativeCompletionSource,
    clear() {
      clearRecovery()
      pending.length = 0
      listeners.clear()
      messages.clear()
      terminal = undefined
    }
  }
}
