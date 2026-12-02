import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { TerminalCreateOptions } from '../runtime/runtime-terminal-contracts'
import {
  reserveSessionNativeOperationCapture,
  type SessionNativeOperationLaunchInput
} from './session-native-operation-capture'
import {
  createSessionNativeRunTask,
  commitSessionNativeDispatch,
  checkSessionNativeOperationLedger
} from './session-native-operation-domain'
import {
  createSessionNativeRetirementTicket,
  retireSessionNativeOperation
} from './session-native-operation-retirement'
import {
  recordSessionNativeAttempt,
  observeSessionNativeTurn,
  readSessionNativeExecution
} from './session-native-execution'
import {
  SESSION_NATIVE_PROMPT,
  type SessionNativeOperation,
  type SessionNativeOperationPorts
} from './session-native-operation-contracts'
import { stopSessionNativeOperationResources } from './session-native-operation-resources'

// Main alone supplies policy; start permission never attests the future child.
export type SessionNativeVerifiedLaunch = {
  mayStart(operation: SessionNativeOperation): boolean
  waitForChild(operation: SessionNativeOperation): Promise<void>
  childCurrent(operation: SessionNativeOperation): boolean
  optionsFor(operation: SessionNativeOperation): Readonly<TerminalCreateOptions>
  acceptsFinalLaunch(
    operation: SessionNativeOperation,
    input: SessionNativeOperationLaunchInput
  ): boolean
}
const required = <T>(value: T | undefined): T => {
  if (!value) {
    throw new Error('OPERATION_IDENTITY_UNAVAILABLE')
  }
  return value
}

export function createSessionNativeOperationPorts(
  runtime: OrcaRuntimeService,
  verifiedLaunch?: SessionNativeVerifiedLaunch,
  recordEvidence?: (operation: SessionNativeOperation) => void
): SessionNativeOperationPorts {
  const identities = (op: SessionNativeOperation) => required(op.capture).identities()
  return {
    mayStart: (op) => verifiedLaunch?.mayStart(op) === true,
    verifyChild: (op) => required(verifiedLaunch).waitForChild(op),
    childCurrent: (op) => verifiedLaunch?.childCurrent(op) === true,
    reserve: (op, check) =>
      reserveSessionNativeOperationCapture(runtime, {
        operation: op,
        proof: op.proof,
        coordinator: op.roles.coordinator,
        agent: op.roles.agent,
        acceptAttempt: (input) =>
          !op.abort.signal.aborted &&
          op.state === 'SUBMITTING' &&
          input.runId === op.ledger?.run.id &&
          input.taskId === op.ledger?.task?.id &&
          input.dispatchId === op.ledger?.dispatch?.id &&
          input.requestId === op.requestId &&
          input.terminalHandle === op.roles.agent.terminalHandle &&
          input.created &&
          !input.structured,
        isCurrent: () => {
          try {
            check()
            return true
          } catch {
            return false
          }
        },
        validateLaunch: (input) =>
          verifiedLaunch?.mayStart(op) === true && verifiedLaunch.acceptsFinalLaunch(op, input)
      }),
    async create(op, role, check) {
      check()
      const reserved = op.roles[role]
      op.uncertainSpawn = true
      const result = await runtime.createTerminal(op.proof.workspaceId, {
        ...(role === 'agent' ? required(verifiedLaunch).optionsFor(op) : {}),
        presentation: 'background',
        focus: false,
        rendererBacked: false,
        surfaceOwner: false,
        cwd: op.proof.canonicalRoot,
        preAllocatedHandle: reserved.terminalHandle,
        tabId: reserved.tabId,
        leafId: reserved.leafId,
        signal: op.abort.signal,
        onPtySpawnCommitted: () => {
          op.uncertainSpawn = true
        }
      })
      const bound = identities(op)[role]
      if (
        !bound ||
        result.handle !== reserved.terminalHandle ||
        result.ptyId !== bound.origin.ptyId
      ) {
        throw new Error('SPAWN_IDENTITY_UNPROVEN')
      }
      op.uncertainSpawn = false
      op.effects.push(`${role.toUpperCase()}_SPAWN_BOUND`)
      check()
    },
    createRecords(op, check) {
      const coordinator = required(identities(op).coordinator)
      return createSessionNativeRunTask(runtime, {
        coordinatorHandle: coordinator.terminalHandle,
        coordinatorPaneKey: required(coordinator.authority.paneKey ?? undefined),
        coordinatorProcessIncarnation: coordinator.processIncarnation,
        prompt: SESSION_NATIVE_PROMPT,
        checkCurrent: check,
        captureRunCreation: () => required(op.capture).captureRunCreation(),
        onLedger: (ledger) => {
          op.ledger = ledger
        }
      })
    },
    checkRecords: (op) => checkSessionNativeOperationLedger(runtime, required(op.ledger)),
    async wait(op) {
      const handle = required(identities(op).agent).terminalHandle
      const result = await runtime.waitForTerminal(handle, {
        condition: 'tui-idle',
        timeoutMs: Math.max(1, Math.min(30_000, op.proof.expiresAt - performance.now())),
        signal: op.abort.signal
      })
      if (
        !result.satisfied ||
        result.condition !== 'tui-idle' ||
        result.handle !== handle ||
        result.status === 'exited'
      ) {
        throw new Error('AGENT_READINESS_UNPROVEN')
      }
    },
    commit(op, check) {
      const agent = required(identities(op).agent)
      return commitSessionNativeDispatch(runtime, required(op.ledger), {
        agentHandle: agent.terminalHandle,
        agentPaneKey: required(agent.authority.paneKey ?? undefined),
        agentProcessIncarnation: agent.processIncarnation,
        agentLaunchTokenHash: required(agent.authority.launchTokenHash ?? undefined),
        checkCurrent: check
      })
    },
    recordAttempt(op) {
      const ledger = required(op.ledger)
      recordSessionNativeAttempt(runtime, {
        runId: ledger.run.id,
        taskId: required(ledger.task).id,
        dispatchId: required(ledger.dispatch).id,
        terminalHandle: required(identities(op).agent).terminalHandle,
        requestId: required(op.requestId),
        created: true,
        structured: false
      })
    },
    send(op, options) {
      let writes = 0
      return runtime.sendTerminalAgentPrompt(
        required(identities(op).agent).terminalHandle,
        SESSION_NATIVE_PROMPT,
        {
          ...options,
          signal: op.abort.signal,
          requestId: required(op.requestId),
          acceptQueued: true,
          observationTimeoutMs: 0,
          afterWrite: () => {
            op.effects.push(++writes === 1 ? 'PASTE_WRITTEN' : 'ENTER_WRITTEN')
            recordEvidence?.(op)
          },
          onInputAccepted: () => {
            op.effects.push('INPUT_ACCEPTED')
            recordEvidence?.(op)
          }
        }
      )
    },
    async observe(op, prompt, check) {
      const observed = await runtime.observeTerminalAgentPrompt(
        required(identities(op).agent).terminalHandle,
        prompt,
        Math.max(1, Math.min(10_000, op.proof.expiresAt - performance.now())),
        op.abort.signal
      )
      check()
      if (!op.abort.signal.aborted) {
        observeSessionNativeTurn(runtime, required(required(op.ledger).dispatch).id, observed)
      }
    },
    retire(op, isCurrentSlot) {
      const saved = op.capture ? Object.values(identities(op)) : []
      if (!op.ledger) {
        if (op.uncertainSpawn) {
          return { status: 'QUARANTINED' }
        }
        op.effects.push(...stopSessionNativeOperationResources(runtime, saved, isCurrentSlot))
        return { status: 'RETIRED' }
      }
      const ticket = createSessionNativeRetirementTicket(runtime, op.ledger, {
        isCurrentSlot,
        identitiesMatch: () =>
          Object.values(identities(op)).every((saved) => {
            const authority = runtime.getOrchestrationDispatchAuthority(saved.terminalHandle)
            return !authority || JSON.stringify(authority) === JSON.stringify(saved.authority)
          })
      })
      const result = retireSessionNativeOperation(ticket, op.reason ?? 'admission-failed')
      if (result.firstError) {
        op.failures.push(result.firstError)
      }
      if (result.cleanupError) {
        op.failures.push(result.cleanupError)
      }
      if (result.status === 'RETIRED') {
        op.effects.push(...stopSessionNativeOperationResources(runtime, saved, isCurrentSlot))
      }
      return result
    },
    resourcesRetired: (op) =>
      !op.uncertainSpawn &&
      (!op.capture ||
        Object.values(identities(op)).every(
          (saved) => runtime.getPtyLivenessVerdict(saved.origin.ptyId)?.status === 'exited'
        )),
    readProof: (projectId) => readSessionNativeExecution(runtime, projectId)
  }
}
