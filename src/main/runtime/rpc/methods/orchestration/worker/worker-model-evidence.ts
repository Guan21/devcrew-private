import { isAbsolute } from 'node:path'
import { isCapabilityEnabledForBuildProfile } from '../../../../../../shared/corporate-build-profile'
import { resolveTuiAgentLaunchArgs } from '../../../../../../shared/tui-agent-launch-defaults'
import { canonicalWorktreeIdentity } from '../../../../../../shared/worktree/identity'
import { harnessAuthorityKey, harnessControl } from '../../../../../harness/control'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RunRow } from '../../../../orchestration/types'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'
import type { ResolvedWorktree } from '../../../../runtime-worktree-path-identity'
import type { RpcContext } from '../../../core'
import {
  decideWorkerStartMode,
  readWorkerStartModeSettings,
  resolveWorkerStartModeOnHost
} from '../../orchestration-worker-start-mode'
import type { WorkerStartInput } from './worker-start-schema'

function localTarget(tree: ResolvedWorktree | undefined, selector: string) {
  return !!(
    tree?.id &&
    tree.hostId === 'local' &&
    tree.isBare === false &&
    tree.isMainWorktree === false &&
    tree.identity?.executionHostId === 'local' &&
    tree.identity.instanceId &&
    tree.identity.key === canonicalWorktreeIdentity({ ...tree.identity, worktreeId: tree.id }) &&
    selector === `identity:${tree.identity.key}` &&
    isAbsolute(tree.path)
  )
}

function safeWorkerMode(runtime: OrcaRuntimeService) {
  const settings = readWorkerStartModeSettings(runtime)
  // The default TUI flags include approval bypass and are not considered a customization.
  if (
    !settings ||
    !isCapabilityEnabledForBuildProfile('native-chat') ||
    resolveTuiAgentLaunchArgs('codex', settings.agentDefaultArgs).trim()
  ) {
    return null
  }
  const mode = decideWorkerStartMode({ params: { agent: 'codex' }, settings })
  return mode.mode === 'structured' ? mode : null
}

export async function supportsWorkerModelEvidence(
  runtime: OrcaRuntimeService,
  worktree: string
): Promise<string | null> {
  try {
    const mode = safeWorkerMode(runtime)
    if (!mode || !worktree.startsWith('identity:wt2:local:')) {
      return null
    }
    const tree = await runtime.showManagedWorktree(worktree)
    if (!localTarget(tree, worktree)) {
      return null
    }
    const supported = await resolveWorkerStartModeOnHost(runtime, mode, tree.id, 'codex')
    return supported.mode === 'structured' ? tree.path : null
  } catch {
    return null
  }
}

function denied(): never {
  throw new OrchestrationError(
    'consumer_fenced',
    'Studio requires the approved local coordinator, worktree and structured Codex model.',
    { effectsApplied: false }
  )
}

export function guardStudioPlacement(params: WorkerStartInput, run: RunRow, mode: string) {
  if (!params.requireModelEvidence && !harnessControl.hasStudioSession(run.id)) {
    return
  }
  if (
    !params.requireModelEvidence ||
    mode !== 'structured' ||
    params.agent !== 'codex' ||
    !params.model ||
    !params.task ||
    params.on ||
    params.terminal ||
    params.retryOf ||
    params.effort ||
    params.devMode ||
    params.run !== run.id ||
    !params.worktree?.startsWith('identity:wt2:local:')
  ) {
    denied()
  }
}

// Check after all asynchronous placement probes, immediately before the dispatch transaction.
export function consumeStudioApproval(
  params: WorkerStartInput,
  run: RunRow,
  mode: string,
  tree: ResolvedWorktree | undefined,
  context?: RpcContext
) {
  guardStudioPlacement(params, run, mode)
  if (!params.requireModelEvidence) {
    return
  }
  const evidence = context?.orchestrationCompatibilityEvidence
  if (
    !context?.authenticatedLocalSocket ||
    context.clientKind !== undefined ||
    context.orchestrationCapability !== undefined ||
    evidence?.terminalHandle !== params.from ||
    !evidence.launchToken ||
    !evidence.paneKey ||
    evidence.host !== undefined ||
    !tree ||
    !params.worktree ||
    !localTarget(tree, params.worktree) ||
    !params.model ||
    !params.task
  ) {
    denied()
  }
  const { runtime } = context
  if (!safeWorkerMode(runtime)) {
    denied()
  }
  const authority = runtime.verifyOrchestrationCompatibilityCaller(evidence, {
    currentRuntimeLaunchSufficient: true
  })
  const db = runtime.getOrchestrationDb()
  const current = db.getCurrentRunForPane(evidence.paneKey)
  if (
    authority?.hostScope.kind !== 'local' ||
    authority.hostScope.hostId !== 'local' ||
    authority.terminalHandle !== params.from ||
    !authority.processIncarnation ||
    authority.paneKey !== evidence.paneKey ||
    runtime.getTerminalPaneKey(params.from) !== authority.paneKey ||
    current?.id !== run.id ||
    current.legacy !== 0 ||
    current.coordinator_handle !== params.from ||
    current.coordinator_pane_key !== authority.paneKey ||
    current.consumer_generation !== run.consumer_generation ||
    db.getActiveDispatchForIdentity(params.from, authority.paneKey) ||
    db.findActiveRemoteAttachmentForPane(authority.paneKey) ||
    !harnessControl.consumeStudioStart({
      run: run.id,
      generation: run.consumer_generation,
      from: params.from,
      authority: harnessAuthorityKey(
        runtime.getRuntimeId(),
        params.from,
        authority.paneKey,
        authority.processIncarnation
      ),
      worktree: params.worktree,
      taskId: params.task,
      model: params.model,
      path: tree.path
    })
  ) {
    denied()
  }
}
