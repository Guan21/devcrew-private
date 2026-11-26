import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RuntimePtyController } from '../runtime/runtime-pty-controller-contract'
import type { TerminalWorkspaceLaunchScope } from '../runtime/runtime-legacy-worker-terminal-recovery-types'
import { captureNativeRunLaunch } from './native-run-admission'

export function captureNativeBackgroundLaunch(
  runtime: OrcaRuntimeService,
  workspace: Pick<TerminalWorkspaceLaunchScope, 'id' | 'connectionId'>,
  cwd: string
) {
  const attempt = captureNativeRunLaunch(runtime, {
    worktreeId: workspace.id,
    connectionId: workspace.connectionId,
    cwd
  })
  return (
    attempt && {
      complete(
        result: Awaited<ReturnType<NonNullable<RuntimePtyController['spawn']>>>,
        handle: string,
        adoptedBeforeLaunch: boolean
      ) {
        return attempt.complete({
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
      discard: () => attempt.discard()
    }
  )
}
