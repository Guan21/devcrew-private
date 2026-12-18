import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime/runtime-terminal-contracts'
import type { RuntimePtyWorktreeRecord } from '../runtime/runtime-terminal-state-records'
import { NativeLaunchCapabilityGate } from './native-launch-capability'
import type { ProjectResourceAuthorizationSource } from './project-resource-authorization'

export type NativeRunLaunchRequest = {
  worktreeId?: string
  connectionId?: string | null
  cwd?: string
}
export type NativeRunLaunchActual = NativeRunLaunchRequest & {
  ptyId: string
  handle?: string
  adopted: boolean
  incarnationId?: string
  wslDistro?: string | null
}
export type NativeRunLaunchAttempt = {
  complete(actual: NativeRunLaunchActual): boolean
  discard(): void
}

export function createNativeRunLaunchObserver(
  runtime: OrcaRuntimeService,
  source: ProjectResourceAuthorizationSource | undefined,
  active: () => boolean,
  now: () => number,
  invalidated: () => void
) {
  let revision = 0
  const host = runtime as unknown as {
    runtimeId: string
    ptysById: Map<string, RuntimePtyWorktreeRecord>
    issuePtyHandle(pty: RuntimePtyWorktreeRecord): string
  }
  const gate = new NativeLaunchCapabilityGate(
    host.runtimeId,
    source && {
      ...source,
      resolve: source.resolve.bind(source),
      reserve: source.reserve?.bind(source),
      subscribe: (callback) =>
        source.subscribe(() => {
          revision++
          callback()
          invalidated()
        })
    },
    now,
    invalidated
  )
  return {
    capture(input: NativeRunLaunchRequest): NativeRunLaunchAttempt | null {
      let token: object | null = null
      try {
        const startedAt = revision
        if (
          !source?.resolveLaunchRequest ||
          !input.worktreeId ||
          input.connectionId != null ||
          !active()
        ) {
          return null
        }
        const selected = source.resolveLaunchRequest(input.worktreeId, input.cwd)
        if (
          startedAt !== revision ||
          !selected ||
          selected.worktreeId !== input.worktreeId ||
          (input.cwd !== undefined && selected.cwd !== input.cwd)
        ) {
          return null
        }
        const request = Object.freeze({ ...selected })
        token = gate.prepare(request)
        if (!token || startedAt !== revision) {
          gate.discard(token)
          return null
        }
        const capability = token
        let pending = true
        const discard = () => {
          pending = false
          gate.discard(capability)
        }
        return {
          discard,
          complete(actual) {
            if (!pending) {
              return false
            }
            pending = false
            try {
              if (
                !active() ||
                startedAt !== revision ||
                actual.adopted ||
                actual.connectionId != null ||
                actual.wslDistro ||
                actual.cwd !== request.cwd ||
                (actual.worktreeId !== undefined && actual.worktreeId !== request.worktreeId)
              ) {
                return false
              }
              const pty = host.ptysById.get(actual.ptyId)
              if (
                !pty?.connected ||
                !actual.incarnationId ||
                pty.incarnationId !== actual.incarnationId
              ) {
                return false
              }
              const liveness = runtime.getPtyLivenessVerdict(actual.ptyId)
              if (liveness && liveness.status !== 'live') {
                return false
              }
              const handle = actual.handle ?? host.issuePtyHandle(pty)
              const terminal = runtime.getOrchestrationDispatchAuthority(handle)
              if (
                !terminal ||
                terminal.ptyId !== actual.ptyId ||
                terminal.worktreeId !== request.worktreeId
              ) {
                return false
              }
              return gate.consume(capability, terminal, false)
            } catch {
              return false
            } finally {
              gate.discard(capability)
            }
          }
        }
      } catch {
        gate.discard(token)
        return null
      }
    },
    fingerprint(terminal: OrchestrationCompatibilityTerminalAuthority): string | null {
      return gate.fingerprint(terminal)
    },
    invalidate: (ptyId?: string) => {
      revision++
      gate.invalidate(ptyId)
    },
    dispose: () => {
      revision++
      gate.dispose()
    }
  }
}
