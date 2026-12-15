import { createHash } from 'node:crypto'
import { harnessPulseSchema } from '../../../../../shared/harness/control'
import { harnessControl } from '../../../../harness/control'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import { defineMethod } from '../../core'
import { resolveRunScope } from './runs/run-scope'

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
  handler: (params, context) => {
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
    const authorityKey = createHash('sha256')
      .update(JSON.stringify([runtime.getRuntimeId(), terminalHandle, paneKey, processIncarnation]))
      .digest('hex')
    return harnessControl.pulse(params, authorityKey)
  }
})
