import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimePtyController } from '../runtime/runtime-pty-controller-contract'
import type { TerminalWorkspaceLaunchScope } from '../runtime/runtime-legacy-worker-terminal-recovery-types'
import { captureNativeRunLaunch } from './native-run-admission'
import {
  captureSessionNativeOperationLaunch,
  type SessionNativeOperationLaunchInput
} from './session-native-operation-capture'

export function captureNativeBackgroundLaunch(
  runtime: OrcaRuntimeService,
  workspace: Pick<TerminalWorkspaceLaunchScope, 'id' | 'connectionId'>,
  cwd: string,
  identity?: { handle: string; paneKey: string }
) {
  const session = identity
    ? captureSessionNativeOperationLaunch(runtime, workspace, cwd, identity)
    : null
  const attempt = captureNativeRunLaunch(runtime, {
    worktreeId: workspace.id,
    connectionId: workspace.connectionId,
    cwd
  })
  return (
    (attempt || session) && {
      assertCurrent: () => session?.assertCurrent(),
      assertBeforeSpawn: (input: SessionNativeOperationLaunchInput) =>
        session?.assertBeforeSpawn(input),
      complete(
        result: Awaited<ReturnType<NonNullable<RuntimePtyController['spawn']>>>,
        handle: string,
        adoptedBeforeLaunch: boolean
      ) {
        session?.complete(result, handle, adoptedBeforeLaunch)
        return attempt?.complete({
          ptyId: result.id,
          incarnationId: result.incarnationId,
          handle,
          cwd,
          worktreeId: workspace.id,
          connectionId: workspace.connectionId,
          wslDistro: result.wslDistro,
          adopted:
            result.isReattach !== false ||
            Boolean(result.stablePaneOwner) ||
            adoptedBeforeLaunch ||
            result.agentSessionEnsure?.disposition === 'adopted'
        })
      },
      discard() {
        session?.discard()
        attempt?.discard()
      }
    }
  )
}
