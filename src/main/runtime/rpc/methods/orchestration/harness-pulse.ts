import { projectLiveness } from '../../../../../shared/orchestration-fleet-worker-projection'
import { canonicalWorktreeIdentity } from '../../../../../shared/worktree/identity'
import { harnessPulseSchema } from '../../../../../shared/harness/control'
import { harnessAuthorityKey, harnessControl } from '../../../../harness/control'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod } from '../../core'
import { resolveRunScope } from './runs/run-scope'
import { structuredFleetStatusReader } from './worker/structured-fleet-status'
import { supportsWorkerModelEvidence } from './worker/worker-model-evidence'

function denied(): never {
  throw new OrchestrationError(
    'consumer_fenced',
    'Harness requires the current local coordinator.',
    { effectsApplied: false }
  )
}

export const HARNESS_PULSE_METHOD = defineMethod({
  name: 'orchestration.harnessPulse',
  params: harnessPulseSchema,
  handler: async (params, context) => {
    const { runtime, orchestrationCompatibilityEvidence: evidence } = context
    if (
      context.authenticatedLocalSocket !== true ||
      context.clientKind !== undefined ||
      context.orchestrationCapability !== undefined ||
      evidence?.terminalHandle !== params.from ||
      !evidence.paneKey ||
      !evidence.launchToken ||
      evidence.host !== undefined
    ) {
      denied()
    }
    const { studioDigest } = params.target
    let studioPath: string | undefined
    if (studioDigest) {
      if (
        !runtime.verifyOrchestrationCompatibilityCaller(evidence, {
          currentRuntimeLaunchSufficient: true
        })
      ) {
        denied()
      }
      studioPath = (await supportsWorkerModelEvidence(runtime, params.target.worktree)) ?? undefined
      if (!studioPath) {
        denied()
      }
    }
    const tree = params.attention
      ? await runtime.showManagedWorktree(params.target.worktree)
      : undefined
    const authority = runtime.verifyOrchestrationCompatibilityCaller(evidence, {
      currentRuntimeLaunchSufficient: true
    })
    if (
      authority?.hostScope.kind !== 'local' ||
      authority.hostScope.hostId !== 'local' ||
      authority.terminalHandle !== params.from ||
      !authority.processIncarnation ||
      authority.paneKey !== evidence.paneKey ||
      runtime.getTerminalPaneKey(params.from) !== authority.paneKey
    ) {
      denied()
    }
    const db = runtime.getOrchestrationDb()
    const { paneKey, processIncarnation, terminalHandle } = authority
    const run = resolveRunScope(runtime, {
      runId: params.target.run,
      callerTerminalHandle: terminalHandle,
      callerPaneKey: paneKey,
      requireCurrentConsumer: true
    })
    if (
      run.legacy !== 0 ||
      run.id !== params.target.run ||
      run.coordinator_handle !== terminalHandle ||
      run.coordinator_pane_key !== paneKey ||
      run.consumer_generation !== params.generation ||
      db.getActiveDispatchForIdentity(terminalHandle, paneKey) ||
      db.findActiveRemoteAttachmentForPane(paneKey)
    ) {
      denied()
    }
    const authorityKey = harnessAuthorityKey(
      runtime.getRuntimeId(),
      terminalHandle,
      paneKey,
      processIncarnation
    )
    const runtimeId = runtime.getRuntimeId()
    const task = params.tasks.find((t) => t.taskId === params.attentionTaskId)
    let attentionSessionId: string | undefined
    if (
      task?.dispatchId &&
      tree?.hostId === 'local' &&
      tree.isMainWorktree === false &&
      tree.isBare === false &&
      tree.identity?.executionHostId === 'local' &&
      tree.identity.instanceId &&
      tree.identity.key === canonicalWorktreeIdentity({ ...tree.identity, worktreeId: tree.id }) &&
      `identity:${tree.identity.key}` === params.target.worktree
    ) {
      const rows = db.listWorkerTerminalResources({ dispatchIds: [task.dispatchId], limit: 1 })
      const row = rows[0]
      if (
        row?.runId === run.id &&
        row.taskId === task.taskId &&
        row.dispatchId === task.dispatchId &&
        row.worktreeId === tree.id &&
        row.dispatchStatus === 'dispatched'
      ) {
        const now = Date.now()
        const status = structuredFleetStatusReader(rows, now, runtimeId)?.(row)
        const requested = status?.pendingApproval
          ? 'approval'
          : status?.pendingInput
            ? 'input'
            : undefined
        if (
          requested &&
          requested === params.attention &&
          status?.evidence &&
          projectLiveness(
            {
              ...row,
              resource: row.resource
                ? {
                    hostScope: row.resource.host_scope,
                    releaseState: row.resource.release_state
                  }
                : null
            },
            status.evidence,
            now
          ).verdict === 'live'
        ) {
          attentionSessionId = status.sessionId
        }
      }
    }
    const reply = harnessControl.pulse(params, authorityKey, studioPath, {
      runtimeId,
      attentionSessionId
    })
    return studioDigest ? { ...reply, studioDigest } : reply
  }
})
