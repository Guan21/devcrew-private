import { createHash } from 'node:crypto'
import type {
  SessionNativeAttemptIdentity,
  SessionNativeProviderTurn,
  SessionNativeAttemptSnapshot
} from '../../shared/session-native-attempt-result'
import type { SessionNativeAttemptResults } from './session-native-attempt-results'
import type {
  SessionNativeAttempt,
  SessionProjectProof
} from './session-native-execution-contracts'

export type SessionNativeCompletionDependencies = {
  results?: SessionNativeAttemptResults
  completionSource?: SessionNativeCompletionSource
}

export function createSessionNativeCompletionTracking(
  d: SessionNativeCompletionDependencies & { changed(): void }
) {
  const stops = new Map<string, () => void>()
  const completion =
    d.results &&
    createSessionNativeAttemptCompletion({
      store: d.results,
      source: d.completionSource,
      changed: d.changed
    })
  const drop = (id: string) => {
    stops.get(id)?.()
    stops.delete(id)
  }
  return {
    drop,
    clear() {
      for (const id of stops.keys()) {
        drop(id)
      }
    },
    capture(
      input: SessionNativeAttempt,
      proof: SessionProjectProof,
      agentInstanceId: string,
      generation: number,
      current: () => boolean
    ) {
      if (!completion || stops.has(input.dispatchId)) {
        return
      }
      stops.set(
        input.dispatchId,
        completion.track(
          {
            projectId: proof.projectId,
            workspaceId: proof.workspaceId,
            runId: input.runId,
            taskId: input.taskId,
            attemptId: input.dispatchId,
            authorizationEpoch: proof.ownershipEpoch,
            authorizationSessionId: proof.sessionId,
            grantId: proof.grantId,
            agentInstanceId,
            generation,
            requestId: input.requestId
          },
          current
        )
      )
    }
  }
}

export type SessionNativeCompletionEvent = Omit<
  SessionNativeAttemptSnapshot,
  'receivedAt' | 'resultSha256'
>
export type SessionNativeCompletionSource = {
  // Only a Main-owned transport may bind an already-verified request to its actual started turn.
  // PTY Stop/session previews lack that protocol association and must return null.
  bind(identity: SessionNativeAttemptIdentity):
    | (SessionNativeProviderTurn & {
        startedAt: number
        subscribe(listener: (event: SessionNativeCompletionEvent) => void): () => void
      })
    | null
}

export function createSessionNativeAttemptCompletion(d: {
  store: SessionNativeAttemptResults
  source?: SessionNativeCompletionSource
  now?: () => number
  changed(): void
  finalize?(snapshot: SessionNativeAttemptSnapshot, current: () => boolean): boolean
}) {
  const now = d.now ?? Date.now
  return {
    track(input: SessionNativeAttemptIdentity, current: () => boolean): () => void {
      const identity = Object.freeze({ ...input })
      const binding = d.source?.bind(identity)
      if (!binding || !current()) {
        return () => {}
      }
      const turn = Object.freeze({
        provider: binding.provider,
        providerSessionId: binding.providerSessionId,
        providerThreadId: binding.providerThreadId,
        providerTurnId: binding.providerTurnId
      })
      if (
        turn.provider !== 'codex' ||
        ![turn.providerSessionId, turn.providerThreadId, turn.providerTurnId].every(
          (value) => typeof value === 'string' && value.length > 0
        ) ||
        !Number.isFinite(binding.startedAt) ||
        binding.startedAt < 0 ||
        !Number.isSafeInteger(identity.generation) ||
        identity.generation < 0
      ) {
        return () => {}
      }
      const startedAt = binding.startedAt
      let retired = false
      const live = () => !retired && current()
      const unsubscribe = binding.subscribe((event) => {
        try {
          if (
            !live() ||
            !event ||
            Object.entries({ ...identity, ...turn }).some(
              ([key, value]) => event[key as keyof SessionNativeCompletionEvent] !== value
            ) ||
            event.event !== 'turn/completed' ||
            event.source !== 'main-owned-provider' ||
            !['succeeded', 'failed'].includes(event.terminalState) ||
            !Number.isFinite(event.observedAt) ||
            event.observedAt < startedAt ||
            typeof event.result !== 'string' ||
            Buffer.byteLength(event.result, 'utf8') > 16_384
          ) {
            return
          }
          const receivedAt = now()
          if (!Number.isFinite(receivedAt) || receivedAt < 0) {
            return
          }
          const snapshot: SessionNativeAttemptSnapshot = {
            ...identity,
            ...turn,
            event: 'turn/completed',
            source: 'main-owned-provider',
            terminalState: event.terminalState,
            observedAt: event.observedAt,
            receivedAt,
            result: event.result,
            resultSha256: createHash('sha256').update(event.result).digest('hex')
          }
          if (!(d.finalize ? d.finalize(snapshot, live) : d.store.write(snapshot, live))) {
            retired = true
            return
          }
          d.changed()
        } catch {
          // Conflicts/storage failures never authorize a replacement or a UI completion.
          retired = true
        }
      })
      return () => {
        retired = true
        try {
          unsubscribe()
        } catch {
          /* A failed detach cannot restore completion authority. */
        }
      }
    }
  }
}
