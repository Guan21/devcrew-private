import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimePtyController } from '../runtime/runtime-pty-controller-contract'
import type { SessionNativeOperationIdentity } from './session-native-operation-capture'

export function stopSessionNativeOperationResources(
  runtime: OrcaRuntimeService,
  identities: readonly SessionNativeOperationIdentity[],
  isCurrentSlot: () => boolean
): string[] {
  const effects: string[] = []
  const local = runtime as unknown as { ptyController?: RuntimePtyController }
  for (const saved of identities) {
    const authority = runtime.getOrchestrationDispatchAuthority(saved.terminalHandle)
    if (
      !isCurrentSlot() ||
      !authority ||
      !local.ptyController ||
      JSON.stringify(authority) !== JSON.stringify(saved.authority)
    ) {
      effects.push('PROCESS_unverifiable')
      continue
    }
    try {
      if (runtime.getPtyLivenessVerdict(saved.origin.ptyId)?.status !== 'exited') {
        effects.push(
          local.ptyController.kill(saved.origin.ptyId)
            ? 'PROCESS_STOP_REQUESTED'
            : 'PROCESS_STOP_UNCONFIRMED'
        )
      }
    } catch {
      effects.push('PROCESS_STOP_UNCONFIRMED')
    }
    effects.push(
      `PROCESS_${runtime.getPtyLivenessVerdict(saved.origin.ptyId)?.status ?? 'unverifiable'}`
    )
  }
  return effects
}
