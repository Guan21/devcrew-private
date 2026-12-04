import type { IPty } from 'node-pty'
import { terminatePtyJob } from '../windows/windows-pty-job'

const terminations = new WeakSet<IPty>()

export function terminateFailedWindowsPty(id: string, incarnationId: string, proc: IPty): void {
  if (terminations.has(proc)) {
    return
  }
  terminations.add(proc)
  let failureHandled = false
  const onTerminationFailure = (error: unknown): void => {
    if (failureHandled) {
      return
    }
    failureHandled = true
    let jobFallback: 'terminated' | 'unavailable' | undefined
    let fallbackError: unknown
    try {
      // A rejected close may have partially succeeded; request only the captured owner's Job.
      jobFallback = terminatePtyJob(proc)
    } catch (caught) {
      fallbackError = caught
    }
    console.error('[pty] failed-spawn termination failed', {
      id,
      incarnationId,
      error,
      jobFallback,
      fallbackError
    })
  }
  try {
    // The pinned extension carries its first owner's failure callback across readiness.
    const kill = proc.kill as (signal?: string, onDeferredError?: (error: unknown) => void) => void
    kill.call(proc, undefined, onTerminationFailure)
  } catch (error) {
    onTerminationFailure(error)
  }
}
