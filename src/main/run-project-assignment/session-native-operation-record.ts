import { randomUUID } from 'node:crypto'
import { makePaneKey } from '../../shared/stable-pane-id'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { SessionNativeOperation } from './session-native-operation-contracts'

export function createSessionNativeOperationRecord(
  runtime: OrcaRuntimeService,
  identity: Pick<SessionNativeOperation, 'sequence' | 'document' | 'proof'>
): SessionNativeOperation {
  const role = () => {
    const tabId = randomUUID(),
      leafId = randomUUID()
    return {
      terminalHandle: runtime.createPreAllocatedTerminalHandle(),
      tabId,
      leafId,
      paneKey: makePaneKey(tabId, leafId)
    }
  }
  return {
    ...identity,
    reference: randomUUID(),
    abort: new AbortController(),
    roles: { coordinator: role(), agent: role() },
    state: 'PREPARING',
    consumed: false,
    uncertainSpawn: false,
    pending: true,
    effects: [],
    failures: [],
    launchPermitted: false,
    environmentVerified: false
  }
}
