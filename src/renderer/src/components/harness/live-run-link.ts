import type { HarnessTarget, HarnessView } from '../../../../shared/harness/control'
import type { DesktopPlan } from './desktop-plan'

export type LiveRunLink = {
  target: HarnessTarget
  plan: DesktopPlan
  connect?: string
  runtimeId: string
  executionDigest: string
}
// Process-local navigation only. Never retain a pulse, approval or worker session here.
let link: LiveRunLink | undefined
const listeners = new Set<() => void>()
export function subscribeLiveRun(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function sameExecution(
  value: Pick<HarnessView, 'runtimeId' | 'executionDigest'>,
  pin: Pick<HarnessView, 'runtimeId' | 'executionDigest'>
) {
  return value.runtimeId === pin.runtimeId && value.executionDigest === pin.executionDigest
}

export function rememberLiveRun(value: LiveRunLink | undefined) {
  if (
    value === link ||
    (value &&
      link &&
      sameExecution(value, link) &&
      value.plan === link.plan &&
      value.connect === link.connect &&
      value.target.run === link.target.run &&
      value.target.worktree === link.target.worktree &&
      value.target.digest === link.target.digest &&
      value.target.maxParallel === link.target.maxParallel &&
      value.target.studioDigest === link.target.studioDigest)
  ) {
    return
  }
  link = value
  for (const listener of listeners) {
    listener()
  }
}
export function lastLiveRun() {
  return link
}
