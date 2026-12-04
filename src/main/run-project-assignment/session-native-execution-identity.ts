import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { LocalRuntimeInspection } from './run-eligibility'
import type {
  SessionProjectProof,
  SessionNativeAttempt,
  SessionNativeRunBinding
} from './session-native-execution'

export function inspectSessionNativeTerminal(runtime: OrcaRuntimeService, handle: string) {
  const local = runtime as unknown as LocalRuntimeInspection
  const authority = runtime.getOrchestrationDispatchAuthority(handle)
  const pty = authority ? local.ptysById.get(authority.ptyId) : null
  if (
    !authority ||
    !pty ||
    authority.runtimeId !== local.runtimeId ||
    authority.terminalHandle !== handle ||
    authority.hostScope.kind !== 'local' ||
    authority.hostScope.hostId !== 'local' ||
    !authority.processIncarnation ||
    !authority.paneKey ||
    !authority.worktreeId ||
    pty.ptyId !== authority.ptyId ||
    pty.worktreeId !== authority.worktreeId ||
    pty.paneKey !== authority.paneKey ||
    !pty.incarnationId ||
    `${pty.ptyId}:${pty.incarnationId}` !== authority.processIncarnation ||
    !pty.connected ||
    pty.connectionId !== null ||
    pty.isWsl !== false ||
    pty.wslDistro !== null ||
    local.getWorkspaceSessionHostIdForWorktree(authority.worktreeId) !== 'local' ||
    runtime.getPtyLivenessVerdict(authority.ptyId)?.status !== 'live'
  ) {
    return null
  }
  return { authority, pty, processIncarnation: authority.processIncarnation }
}
export function sessionNativeRunFingerprint(
  runtime: OrcaRuntimeService,
  runId: string,
  expected: SessionProjectProof,
  proof: (workspaceId: string) => SessionProjectProof | null
) {
  const run = runtime.getOrchestrationDb().getRun(runId)
  if (
    !run ||
    run.legacy !== 0 ||
    run.home_database !== 'this_database' ||
    !run.coordinator_handle ||
    !Number.isSafeInteger(run.consumer_generation) ||
    run.consumer_generation < 1
  ) {
    return null
  }
  const shell = inspectSessionNativeTerminal(runtime, run.coordinator_handle)
  if (
    !shell ||
    shell.pty.launchAgent ||
    run.coordinator_pane_key !== shell.authority.paneKey ||
    shell.authority.worktreeId !== expected.workspaceId ||
    JSON.stringify(proof(expected.workspaceId)) !== JSON.stringify(expected)
  ) {
    return null
  }
  return JSON.stringify([run.id, run.consumer_generation, shell.authority])
}

export function sessionNativeAttemptFingerprint(
  runtime: OrcaRuntimeService,
  input: SessionNativeAttempt,
  binding: SessionNativeRunBinding | undefined,
  runFingerprint: (runId: string, expected: SessionProjectProof) => string | null,
  origins: Map<string, string>
) {
  if (
    !binding ||
    (binding.current && !binding.current()) ||
    runFingerprint(input.runId, binding.proof) !== binding.fingerprint
  ) {
    return null
  }
  const db = runtime.getOrchestrationDb()
  const dispatch = db.getDispatchContextById(input.dispatchId)
  const worker = inspectSessionNativeTerminal(runtime, input.terminalHandle)
  if (
    !dispatch ||
    !worker ||
    db.getDispatchContext(input.taskId)?.id !== input.dispatchId ||
    dispatch.run_id !== input.runId ||
    dispatch.task_id !== input.taskId ||
    dispatch.assignee_handle !== input.terminalHandle ||
    dispatch.assignee_pane_key !== worker.authority.paneKey ||
    dispatch.process_incarnation !== worker.authority.processIncarnation ||
    !dispatch.launch_token_hash ||
    dispatch.launch_token_hash !== worker.authority.launchTokenHash ||
    dispatch.capability_revoked_at ||
    worker.authority.worktreeId !== binding.proof.workspaceId ||
    origins.get(worker.processIncarnation) !== binding.proof.grantId ||
    worker.pty.launchAgent !== 'codex' ||
    !worker.pty.launchToken ||
    worker.pty.launchIncarnationId !== worker.pty.incarnationId
  ) {
    return null
  }
  return JSON.stringify([
    dispatch.id,
    dispatch.consumer_generation,
    worker.authority,
    worker.pty.launchAgent,
    worker.pty.launchIncarnationId,
    runtime.getTerminalPromptRequestBinding(input.terminalHandle)
  ])
}
