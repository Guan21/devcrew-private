import type { HarnessTarget } from '../../../../shared/harness/control'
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
export function rememberLiveRun(value: LiveRunLink | undefined) {
  link = value
}
export function lastLiveRun() {
  return link
}
