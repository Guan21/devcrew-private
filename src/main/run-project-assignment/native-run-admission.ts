import { randomUUID } from 'node:crypto'
import type { OrchestrationCompatibilityEvidence } from '../../shared/orchestration-compatibility-evidence'
import type { RunExecutionIdentity } from '../../shared/run-project-assignment'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime/runtime-terminal-contracts'
import type { LocalRuntimeInspection } from './run-eligibility'

type Admission = {
  epoch: string
  fingerprint: string
  expires: number
  pane: string
  ptyId: string
}
type Registry = {
  record(runId: string, evidence?: OrchestrationCompatibilityEvidence): void
  inspect(runId: string): Readonly<{ epoch: string }> | null
  invalidate(ptyId?: string): void
}
const registries = new WeakMap<object, Registry>()
const CAPACITY = 100
const TTL_MS = 60_000

function current(runtime: OrcaRuntimeService, runId: string) {
  const local = runtime as unknown as LocalRuntimeInspection
  const run = runtime.getOrchestrationDb().getRun(runId)
  if (
    !run ||
    run.legacy !== 0 ||
    run.home_database !== 'this_database' ||
    !run.coordinator_handle ||
    !run.coordinator_pane_key ||
    !Number.isSafeInteger(run.consumer_generation) ||
    run.consumer_generation < 1
  ) {
    return null
  }
  const terminal = runtime.getOrchestrationDispatchAuthority(run.coordinator_handle)
  if (
    !terminal ||
    terminal.runtimeId !== local.runtimeId ||
    terminal.terminalHandle !== run.coordinator_handle ||
    terminal.paneKey !== run.coordinator_pane_key ||
    !terminal.ptyId ||
    !terminal.worktreeId ||
    !terminal.processIncarnation ||
    !terminal.launchTokenHash ||
    terminal.hostScope.kind !== 'local' ||
    terminal.hostScope.hostId !== 'local' ||
    local.getWorkspaceSessionHostIdForWorktree(terminal.worktreeId) !== 'local'
  ) {
    return null
  }
  const liveness = runtime.getPtyLivenessVerdict(terminal.ptyId)
  if (liveness && liveness.status !== 'live') {
    return null
  }
  return {
    terminal,
    fingerprint: JSON.stringify([
      run.id,
      run.consumer_generation,
      terminal.runtimeId,
      terminal.terminalHandle,
      terminal.ptyId,
      terminal.worktreeId,
      terminal.paneKey,
      terminal.processIncarnation,
      terminal.launchTokenHash,
      terminal.hostScope.kind,
      terminal.hostScope.hostId
    ])
  }
}

function matchesCaller(
  terminal: OrchestrationCompatibilityTerminalAuthority,
  caller: ReturnType<OrcaRuntimeService['verifyOrchestrationCompatibilityCaller']>
): boolean {
  return (
    !!caller &&
    caller.hostScope.kind === 'local' &&
    caller.hostScope.hostId === 'local' &&
    caller.terminalHandle === terminal.terminalHandle &&
    caller.paneKey === terminal.paneKey &&
    caller.processIncarnation === terminal.processIncarnation &&
    caller.launchTokenHash === terminal.launchTokenHash
  )
}

// Enabled only by the fixed Personal-local Main candidate gate; no startup backfill.
export function attachNativeRunAdmissions(
  runtime: OrcaRuntimeService,
  enabled: () => boolean,
  now: () => number = () => performance.now()
): () => void {
  const entries = new Map<string, Admission>()
  const active = (): boolean => {
    try {
      if (registries.get(runtime) === registry && enabled()) {
        return true
      }
    } catch {
      /* Optional observation must not affect Run admission. */
    }
    entries.clear()
    return false
  }
  const registry: Registry = {
    invalidate(ptyId) {
      if (ptyId === undefined) {
        entries.clear()
        return
      }
      for (const [id, entry] of entries) {
        if (entry.ptyId === ptyId) {
          entries.delete(id)
        }
      }
    },
    inspect(runId) {
      try {
        if (!active()) {
          return null
        }
        const entry = entries.get(runId)
        if (!entry) {
          return null
        }
        if (now() < entry.expires && current(runtime, runId)?.fingerprint === entry.fingerprint) {
          return Object.freeze({ epoch: entry.epoch })
        }
      } catch {
        /* A lost host or database is unavailable, never proof of exit. */
      }
      entries.delete(runId)
      return null
    },
    record(runId, evidence) {
      try {
        if (!active()) {
          return
        }
        const caller = runtime.verifyOrchestrationCompatibilityCaller(evidence)
        const binding = current(runtime, runId)
        if (!binding || !matchesCaller(binding.terminal, caller)) {
          entries.delete(runId)
          return
        }
        if (registry.inspect(runId)) {
          return
        }
        for (const [id, entry] of entries) {
          if (entry.pane === binding.terminal.paneKey || now() >= entry.expires) {
            entries.delete(id)
          }
        }
        if (entries.size >= CAPACITY) {
          entries.delete(entries.keys().next().value!)
        }
        entries.set(runId, {
          epoch: randomUUID(),
          fingerprint: binding.fingerprint,
          expires: now() + TTL_MS,
          pane: binding.terminal.paneKey!,
          ptyId: binding.terminal.ptyId
        })
      } catch {
        entries.delete(runId)
      }
    }
  }
  registries.set(runtime, registry)
  return () => {
    entries.clear()
    if (registries.get(runtime) === registry) {
      registries.delete(runtime)
    }
  }
}

// Host lifecycle events fence observations even if fields recover before the next read.
export function invalidateNativeRunAdmissions(runtime: object, ptyId?: string): void {
  registries.get(runtime)?.invalidate(ptyId)
}

// The real RPC handlers call this only after the existing SQLite admission commits.
export function recordNativeRunAdmission(
  runtime: OrcaRuntimeService,
  runId: string,
  evidence?: OrchestrationCompatibilityEvidence
): void {
  registries.get(runtime)?.record(runId, evidence)
}

export function inspectNativeRunAdmission(
  runtime: OrcaRuntimeService,
  runId: string
): Readonly<{ epoch: string }> | null {
  return registries.get(runtime)?.inspect(runId) ?? null
}

// A host admission epoch is not an authorized Project/root ownership epoch.
export function nativeRunExecutionIdentity(
  runtime: OrcaRuntimeService,
  runId: string
): RunExecutionIdentity {
  return {
    availability: 'unavailable',
    reason: inspectNativeRunAdmission(runtime, runId)
      ? 'missing_authorized_project_root'
      : 'missing_native_admission'
  }
}
