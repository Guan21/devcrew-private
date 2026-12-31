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
export function matchesTarget(view: Pick<HarnessView, 'target'> | null, target: HarnessTarget) {
  const other = view?.target
  return (
    !!other &&
    other.digest === target.digest &&
    other.run === target.run &&
    other.worktree === target.worktree &&
    other.maxParallel === target.maxParallel &&
    other.studioDigest === target.studioDigest &&
    other.studioReviewDigest === target.studioReviewDigest &&
    other.studioPbiDigest === target.studioPbiDigest &&
    other.studioModel === target.studioModel
  )
}

export function sameExecution(
  value: Pick<HarnessView, 'runtimeId' | 'executionDigest'>,
  pin: Pick<HarnessView, 'runtimeId' | 'executionDigest'>
) {
  return value.runtimeId === pin.runtimeId && value.executionDigest === pin.executionDigest
}

export function rememberView(view: HarnessView, plan?: DesktopPlan, connect?: string) {
  const { target, runtimeId, executionDigest } = view
  if (runtimeId && executionDigest && plan?.digest === target.digest) {
    rememberLiveRun({ target, plan, connect, runtimeId, executionDigest })
  }
}

export function rememberLiveRun(value: LiveRunLink | undefined) {
  if (
    value === link ||
    (value &&
      link &&
      sameExecution(value, link) &&
      value.plan === link.plan &&
      value.connect === link.connect &&
      matchesTarget(value, link.target))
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
