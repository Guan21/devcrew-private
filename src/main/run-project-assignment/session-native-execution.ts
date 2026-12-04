import { randomUUID } from 'node:crypto'
import { createSessionNativeRunCaptures } from './session-native-run-capture'
import { hasSessionNativeHookEvidence } from './session-native-turn-evidence'
import {
  normalizeSessionNativeRoot,
  subscribeSessionNativeSpawnOrigin
} from './session-native-spawn-origin'
import type { RuntimeTerminalPromptDelivery } from '../../shared/runtime-terminal-contracts'
import type { SessionNativeExecutionResult } from '../../shared/session-native-execution'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  SessionProjectProof,
  SessionProjectSource,
  SessionNativeAttempt,
  SessionNativeRunBinding,
  SessionNativeExecutionRegistry
} from './session-native-execution-contracts'
export type {
  SessionProjectProof,
  SessionProjectSource,
  SessionNativeAttempt,
  SessionNativeRunBinding,
  SessionNativeExecutionRegistry
} from './session-native-execution-contracts'
import {
  inspectSessionNativeTerminal,
  sessionNativeRunFingerprint,
  sessionNativeAttemptFingerprint
} from './session-native-execution-identity'

type Execution = {
  input: SessionNativeAttempt
  fingerprint: string
  result?: SessionNativeExecutionResult
}
const absent = (): SessionNativeExecutionResult => ({ availability: 'NOT_PROVEN' })
const registries = new WeakMap<object, SessionNativeExecutionRegistry>()

export function attachSessionNativeExecution(
  runtime: OrcaRuntimeService,
  dependencies: { source: SessionProjectSource; now?: () => number; reservationOnly?: boolean }
): SessionNativeExecutionRegistry {
  registries.get(runtime)?.dispose()
  const now = dependencies.now ?? (() => performance.now())
  const runs = new Map<string, SessionNativeRunBinding>()
  const attempts = new Map<string, Execution>()
  const origins = new Map<string, string>()
  const usedAttempts = new Set<string>()
  const listeners = new Set<() => void>()
  let disposed = false
  function publish() {
    for (const listener of listeners) {
      try {
        listener()
      } catch {
        /* Observers cannot retain authority. */
      }
    }
  }
  function clear() {
    runs.clear()
    origins.clear()
    attempts.clear()
    publish()
  }
  function proof(workspaceId: string) {
    const value = dependencies.source.current(workspaceId)
    return !disposed &&
      value &&
      value.workspaceId === workspaceId &&
      value.projectId &&
      value.grantId &&
      value.ownershipEpoch &&
      value.sessionId &&
      value.canonicalRoot &&
      Number.isFinite(value.expiresAt) &&
      now() < value.expiresAt
      ? value
      : null
  }
  const terminal = (handle: string) => inspectSessionNativeTerminal(runtime, handle)
  const runFingerprint = (runId: string, expected: SessionProjectProof) =>
    sessionNativeRunFingerprint(runtime, runId, expected, proof)
  const runCaptures = createSessionNativeRunCaptures({
    runtime,
    proof,
    runFingerprint,
    runs,
    origins
  })
  const attemptFingerprint = (input: SessionNativeAttempt) =>
    sessionNativeAttemptFingerprint(runtime, input, runs.get(input.runId), runFingerprint, origins)
  function safe<T>(operation: () => T, fallback: T): T {
    try {
      return operation()
    } catch {
      return fallback
    }
  }
  const unsubscribe = dependencies.source.subscribe(clear)
  const stopOrigins = subscribeSessionNativeSpawnOrigin((origin) => {
    if (dependencies.reservationOnly) {
      return
    }
    safe(() => {
      const current = proof(origin.workspaceId)
      if (
        !current ||
        runCaptures.isReserved(current.grantId) ||
        !origin.nativeWindows ||
        !Number.isSafeInteger(origin.pid) ||
        origin.pid < 1 ||
        normalizeSessionNativeRoot(origin.cwd) !== normalizeSessionNativeRoot(current.canonicalRoot)
      ) {
        return
      }
      if (origins.size >= 8) {
        origins.clear()
      }
      origins.set(`${origin.ptyId}:${origin.incarnationId}`, current.grantId)
    }, undefined)
  })
  const registry = {
    reserveRunCreation: runCaptures.reserve,
    captureRunCreation(handle: string) {
      if (dependencies.reservationOnly) {
        return null
      }
      return safe(() => runCaptures.capture(handle), null)
    },
    requiresHookEvidence(handle: string, requestId?: string) {
      return [...attempts.values()].some(
        ({ input }) =>
          input.terminalHandle === handle && (!requestId || input.requestId === requestId)
      )
    },
    captureAttempt(input: SessionNativeAttempt) {
      safe(() => {
        const binding = runs.get(input.runId)
        if (
          !binding ||
          (dependencies.reservationOnly && !binding.acceptAttempt?.(input)) ||
          !input.created ||
          input.structured ||
          !input.requestId ||
          usedAttempts.has(binding.proof.grantId)
        ) {
          return
        }
        const fingerprint = attemptFingerprint(input)
        if (fingerprint) {
          usedAttempts.add(binding.proof.grantId)
          attempts.set(input.dispatchId, { input: { ...input }, fingerprint })
        }
      }, undefined)
    },
    observeTurn(dispatchId: string, prompt?: RuntimeTerminalPromptDelivery) {
      safe(() => {
        const execution = attempts.get(dispatchId)
        if (!execution) {
          return
        }
        const { input } = execution
        const worker = terminal(input.terminalHandle)
        const promptBinding = runtime.getTerminalPromptRequestBinding(input.terminalHandle)
        if (
          !worker ||
          attemptFingerprint(input) !== execution.fingerprint ||
          !prompt ||
          prompt.requestId !== input.requestId ||
          prompt.provider !== 'codex' ||
          prompt.observation !== 'supported' ||
          !hasSessionNativeHookEvidence(prompt) ||
          !prompt.stages.includes('turn_started') ||
          prompt.processIncarnation !== worker.pty.incarnationId ||
          prompt.processIncarnation !== promptBinding.processIncarnation ||
          prompt.generation !== promptBinding.generation
        ) {
          attempts.delete(dispatchId)
          return
        }
        const binding = runs.get(input.runId)!
        execution.result = Object.freeze({
          availability: 'PROVEN',
          evidenceId: randomUUID(),
          projectId: binding.proof.projectId,
          workspaceId: binding.proof.workspaceId,
          runId: input.runId,
          taskId: input.taskId,
          attemptId: input.dispatchId,
          agent: 'codex',
          agentInstanceId: worker.processIncarnation,
          requestId: input.requestId,
          snapshotExpiresAt: 0
        })
        for (const listener of listeners) {
          try {
            listener()
          } catch {
            /* Read-only observer. */
          }
        }
      }, undefined)
    },
    read(projectId: string): SessionNativeExecutionResult {
      return safe(() => {
        for (const [id, execution] of attempts) {
          if (!execution.result) {
            continue
          }
          if (
            execution.result.availability !== 'PROVEN' ||
            execution.result.projectId !== projectId ||
            attemptFingerprint(execution.input) !== execution.fingerprint
          ) {
            attempts.delete(id)
            continue
          }
          return { ...execution.result, snapshotExpiresAt: Date.now() + 500 }
        }
        return absent()
      }, absent())
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    invalidate: clear,
    dispose() {
      disposed = true
      unsubscribe()
      stopOrigins()
      clearInterval(heartbeat)
      clear()
      listeners.clear()
      if (registries.get(runtime) === registry) {
        registries.delete(runtime)
      }
    }
  }
  const heartbeat = setInterval(
    () =>
      safe(() => {
        for (const [id, execution] of attempts) {
          if (attemptFingerprint(execution.input) !== execution.fingerprint) {
            attempts.delete(id)
            publish()
          }
        }
      }, undefined),
    100
  )
  heartbeat.unref?.()
  registries.set(runtime, registry)
  return registry
}

export function captureSessionNativeRunCreation(runtime: OrcaRuntimeService, handle: string) {
  return registries.get(runtime)?.captureRunCreation(handle) ?? null
}
export function reserveSessionNativeRunCreation(
  runtime: OrcaRuntimeService,
  proof: SessionProjectProof,
  current: () => boolean,
  acceptAttempt?: (input: SessionNativeAttempt) => boolean
) {
  const registry = registries.get(runtime)
  if (!registry) {
    throw new Error('session_native_registry_unavailable')
  }
  return registry.reserveRunCreation(proof, current, acceptAttempt)
}
export function recordSessionNativeAttempt(
  runtime: OrcaRuntimeService,
  input: SessionNativeAttempt
): void {
  registries.get(runtime)?.captureAttempt(input)
}
export function observeSessionNativeTurn(
  runtime: OrcaRuntimeService,
  dispatchId: string,
  prompt?: RuntimeTerminalPromptDelivery
): void {
  registries.get(runtime)?.observeTurn(dispatchId, prompt)
}
export function readSessionNativeExecution(
  runtime: OrcaRuntimeService,
  projectId: string
): SessionNativeExecutionResult {
  return registries.get(runtime)?.read(projectId) ?? absent()
}

export function invalidateSessionNativeExecution(runtime: object): void {
  registries.get(runtime)?.invalidate()
}
export function requiresSessionNativeHookEvidence(
  runtime: object,
  handle: string,
  requestId?: string
): boolean {
  return registries.get(runtime)?.requiresHookEvidence(handle, requestId) ?? false
}
