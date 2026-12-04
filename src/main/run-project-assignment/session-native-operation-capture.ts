import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimePtyController } from '../runtime/runtime-pty-controller-contract'
import type {
  SessionProjectProof,
  SessionNativeAttempt
} from './session-native-execution-contracts'
import { reserveSessionNativeRunCreation } from './session-native-execution'
import { inspectSessionNativeTerminal } from './session-native-execution-identity'
import {
  normalizeSessionNativeRoot,
  subscribeSessionNativeSpawnOrigin,
  type SessionNativeSpawnOrigin
} from './session-native-spawn-origin'

type Role = 'coordinator' | 'agent'
type ReservedTerminal = Readonly<{ terminalHandle: string; paneKey: string }>
type SpawnResult = Awaited<ReturnType<NonNullable<RuntimePtyController['spawn']>>>
export type SessionNativeOperationLaunchInput = Readonly<{
  command?: string
  env?: Record<string, string | undefined>
  envToDelete?: string[]
  startupCommandDelivery?: string
  launchConfig?: unknown
  launchAgent?: string
  resumeProviderSession?: unknown
  agentSessionClaim?: unknown
  sequencedStartupCommand?: string
  adoptedBeforeLaunch?: unknown
}>
export type SessionNativeOperationIdentity = Readonly<{
  terminalHandle: string
  processIncarnation: string
  authority: NonNullable<ReturnType<OrcaRuntimeService['getOrchestrationDispatchAuthority']>>
  origin: SessionNativeSpawnOrigin
}>
type Reservation = ReturnType<typeof createReservation>
type ReservationEntry = Pick<Reservation, 'assertCurrent' | 'capture'>
function denyDisposedReservation(): never {
  throw new Error('session_native_operation_invalid')
}
const disposedReservation: ReservationEntry = Object.freeze({
  assertCurrent: denyDisposedReservation,
  capture: denyDisposedReservation
})
const reservations = new WeakMap<object, Map<string, ReservationEntry>>()

export function reserveSessionNativeOperationCapture(
  runtime: OrcaRuntimeService,
  options: {
    operation: object
    proof: SessionProjectProof
    isCurrent(): boolean
    coordinator: ReservedTerminal
    agent: ReservedTerminal
    validateLaunch?(input: SessionNativeOperationLaunchInput): boolean
    acceptAttempt?(input: SessionNativeAttempt): boolean
  }
) {
  const entries = reservations.get(runtime) ?? new Map<string, ReservationEntry>()
  if (
    options.coordinator.terminalHandle === options.agent.terminalHandle ||
    options.coordinator.paneKey === options.agent.paneKey ||
    entries.has(options.coordinator.terminalHandle) ||
    entries.has(options.agent.terminalHandle)
  ) {
    throw new Error('session_native_reservation_conflict')
  }
  const reservation = createReservation(runtime, options)
  entries.set(options.coordinator.terminalHandle, reservation)
  entries.set(options.agent.terminalHandle, reservation)
  reservations.set(runtime, entries)
  return {
    ...reservation.publicHandle,
    dispose() {
      reservation.publicHandle.dispose()
      for (const handle of [options.coordinator.terminalHandle, options.agent.terminalHandle]) {
        if (entries.get(handle) === reservation) {
          entries.set(handle, disposedReservation)
        }
      }
    }
  }
}

function createReservation(
  runtime: OrcaRuntimeService,
  options: {
    operation: object
    proof: SessionProjectProof
    isCurrent(): boolean
    coordinator: ReservedTerminal
    agent: ReservedTerminal
    validateLaunch?(input: SessionNativeOperationLaunchInput): boolean
    acceptAttempt?(input: SessionNativeAttempt): boolean
  }
) {
  const runtimeId = (runtime as unknown as { runtimeId: string }).runtimeId
  const roles = {
    coordinator: Object.freeze({ ...options.coordinator }),
    agent: Object.freeze({ ...options.agent })
  }
  const identities: Partial<Record<Role, SessionNativeOperationIdentity>> = {}
  const origins: SessionNativeSpawnOrigin[] = []
  const captured = new Set<Role>()
  let disposed = false
  const current = () =>
    !disposed &&
    options.isCurrent() &&
    performance.now() < options.proof.expiresAt &&
    (runtime as unknown as { runtimeId: string }).runtimeId === runtimeId
  const run = reserveSessionNativeRunCreation(
    runtime,
    options.proof,
    current,
    options.acceptAttempt
  )
  const stop = subscribeSessionNativeSpawnOrigin((origin) => {
    if (!current()) {
      return
    }
    origins.push(origin)
    if (origins.length > 8) {
      origins.shift()
    }
  })
  function roleFor(handle: string): Role {
    return handle === roles.coordinator.terminalHandle ? 'coordinator' : 'agent'
  }
  function assertCurrent() {
    if (!current()) {
      throw new Error('session_native_operation_invalid')
    }
  }
  function identityCurrent(role: Role) {
    const saved = identities[role]
    if (!saved) {
      return false
    }
    const live = inspectSessionNativeTerminal(runtime, saved.terminalHandle)
    return Boolean(
      live &&
      JSON.stringify(live.authority) === JSON.stringify(saved.authority) &&
      (role === 'coordinator'
        ? !live.pty.launchAgent
        : live.pty.launchAgent === 'codex' &&
          live.pty.launchToken &&
          live.pty.launchIncarnationId === saved.origin.incarnationId)
    )
  }
  return {
    assertCurrent,
    capture(
      handle: string,
      paneKey: string,
      workspace: { id: string; connectionId?: string | null },
      cwd: string
    ) {
      assertCurrent()
      const role = roleFor(handle)
      if (
        roles[role].terminalHandle !== handle ||
        roles[role].paneKey !== paneKey ||
        workspace.id !== options.proof.workspaceId ||
        workspace.connectionId != null ||
        normalizeSessionNativeRoot(cwd) !==
          normalizeSessionNativeRoot(options.proof.canonicalRoot) ||
        captured.has(role)
      ) {
        throw new Error('session_native_reservation_mismatch')
      }
      captured.add(role)
      let spent = false
      return {
        assertCurrent,
        assertBeforeSpawn(input: SessionNativeOperationLaunchInput) {
          assertCurrent()
          if (
            input.adoptedBeforeLaunch ||
            input.resumeProviderSession ||
            input.agentSessionClaim ||
            input.sequencedStartupCommand ||
            (role === 'coordinator'
              ? Boolean(input.command || input.launchConfig || input.launchAgent)
              : input.launchAgent !== 'codex' || !options.validateLaunch?.(input))
          ) {
            throw new Error('session_native_launch_not_empty')
          }
        },
        complete(result: SpawnResult, actualHandle: string, adoptedBeforeLaunch: boolean) {
          if (spent) {
            return
          }
          spent = true
          if (
            !current() ||
            actualHandle !== handle ||
            result.isReattach !== false ||
            result.stablePaneOwner ||
            adoptedBeforeLaunch ||
            result.agentSessionEnsure?.disposition === 'adopted'
          ) {
            return
          }
          const matches = origins.filter(
            (origin) => origin.ptyId === result.id && origin.incarnationId === result.incarnationId
          )
          const origin = matches.length === 1 ? matches[0] : null
          const live = inspectSessionNativeTerminal(runtime, handle)
          if (
            !origin ||
            !live ||
            !origin.nativeWindows ||
            !Number.isSafeInteger(origin.pid) ||
            origin.pid < 1 ||
            result.pid !== origin.pid ||
            origin.workspaceId !== options.proof.workspaceId ||
            normalizeSessionNativeRoot(origin.cwd) !==
              normalizeSessionNativeRoot(options.proof.canonicalRoot) ||
            live.authority.runtimeId !== runtimeId ||
            live.authority.paneKey !== paneKey ||
            live.authority.worktreeId !== options.proof.workspaceId ||
            live.authority.ptyId !== result.id ||
            live.pty.incarnationId !== result.incarnationId ||
            (role === 'coordinator'
              ? Boolean(live.pty.launchAgent)
              : live.pty.launchAgent !== 'codex' ||
                !live.authority.launchTokenHash ||
                !live.pty.launchToken ||
                live.pty.launchIncarnationId !== origin.incarnationId)
          ) {
            return
          }
          identities[role] = Object.freeze({
            terminalHandle: handle,
            processIncarnation: live.processIncarnation,
            authority: Object.freeze({
              ...live.authority,
              hostScope: Object.freeze({ ...live.authority.hostScope })
            }),
            origin
          })
          if (role === 'agent') {
            run.recordOrigin(live.processIncarnation)
          }
        },
        discard() {
          spent = true
        }
      }
    },
    publicHandle: {
      checkCapturedCurrent: () =>
        current() && (Object.keys(identities) as Role[]).every(identityCurrent),
      checkCurrent: () => current() && identityCurrent('coordinator') && identityCurrent('agent'),
      identities: () => ({ ...identities }),
      captureRunCreation() {
        return current() && identityCurrent('coordinator') && identityCurrent('agent')
          ? run.capture(roles.coordinator.terminalHandle)
          : null
      },
      dispose() {
        disposed = true
        stop()
        origins.length = 0
        run.dispose()
      }
    }
  }
}

// Handles stay fenced for this runtime, including after disposal and asynchronous continuations.
export function assertSessionNativeOperationLaunchCurrent(
  runtime: object,
  handle?: string,
  actualHandle = handle
): void {
  const reservation = handle ? reservations.get(runtime)?.get(handle) : null
  if (reservation && handle !== actualHandle) {
    throw new Error('session_native_reservation_mismatch')
  }
  reservation?.assertCurrent()
}
export function captureSessionNativeOperationLaunch(
  runtime: OrcaRuntimeService,
  workspace: { id: string; connectionId?: string | null },
  cwd: string,
  identity: { handle: string; paneKey: string }
) {
  return (
    reservations
      .get(runtime)
      ?.get(identity.handle)
      ?.capture(identity.handle, identity.paneKey, workspace, cwd) ?? null
  )
}
