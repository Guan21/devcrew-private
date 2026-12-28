import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { inspectStudioInput } from '../../shared/harness/studio/worktree-input'
import type {
  HarnessAction,
  HarnessPulse,
  HarnessRequest,
  HarnessTarget,
  HarnessView
} from '../../shared/harness/control'

type HostInfo = Pick<HarnessView, 'runtimeId' | 'attentionSessionId'>
type Entry = {
  host?: HostInfo
  pulse: HarnessPulse
  authority: string
  revision: string
  seen: number
  pending?: { type: HarnessAction; valid: () => boolean }
  lease?: () => boolean
  approvedNode?: string
  checkout?: string
  consuming?: HarnessAction
  history: HarnessView['history']
}
const liveMs = 12_000
const retainedMs = 2 * 60 * 60_000
export function harnessAuthorityKey(
  runtimeId: string,
  terminalHandle: string,
  paneKey: string,
  processIncarnation: string
) {
  return createHash('sha256')
    .update(JSON.stringify([runtimeId, terminalHandle, paneKey, processIncarnation]))
    .digest('hex')
}
function sameBinding(a: HarnessPulse, b: HarnessPulse) {
  return (
    a.from === b.from &&
    a.generation === b.generation &&
    isDeepStrictEqual(a.target, b.target) &&
    a.executionDigest === b.executionDigest &&
    a.maxStarts === b.maxStarts &&
    a.maxMinutes === b.maxMinutes &&
    a.maxUsdCents === b.maxUsdCents
  )
}
function allows(phase: HarnessPulse['phase'], action: HarnessAction) {
  return (
    (phase === 'ready' && action === 'start') ||
    (phase === 'resumable' && action === 'resume') ||
    (phase === 'running' && action === 'pause')
  )
}

// Only a local attested coordinator can publish. The desktop has no worker credentials.
export class HarnessControl {
  private readonly sessions = new Map<string, Entry>()
  constructor(private readonly now = () => performance.now()) {}
  revoke() {
    for (const entry of this.sessions.values()) {
      entry.pending = undefined
      entry.lease = undefined
      entry.approvedNode = undefined
      entry.consuming = undefined
      entry.revision = randomUUID()
    }
  }
  private live(entry: Entry) {
    return (
      this.now() - entry.seen < liveMs &&
      (entry.pulse.waitUntil === undefined || Date.now() < entry.pulse.waitUntil)
    )
  }
  hasStudioSession(run: string) {
    return !!this.sessions.get(run)?.pulse.target.studioDigest
  }
  consumeStudioStart(args: {
    run: string
    generation: number
    authority: string
    from: string
    worktree: string
    model: string
    taskId: string
    path: string
  }) {
    const entry = this.sessions.get(args.run)
    if (
      !entry?.approvedNode ||
      !entry.lease?.() ||
      !this.live(entry) ||
      entry.pending ||
      entry.consuming ||
      entry.authority !== args.authority
    ) {
      return false
    }
    const { phase, from, generation, target, tasks } = entry.pulse
    if (
      phase !== 'running' ||
      from !== args.from ||
      generation !== args.generation ||
      !target.studioDigest ||
      target.worktree !== args.worktree ||
      target.studioModel !== args.model ||
      !tasks.some(
        (t) =>
          t.id === entry.approvedNode &&
          t.taskId === args.taskId &&
          t.state === 'queued' &&
          !t.dispatchId
      )
    ) {
      return false
    }
    entry.approvedNode = undefined
    try {
      const { pbiDigest, checkout } = inspectStudioInput(args.path)
      return pbiDigest === target.studioPbiDigest && checkout === entry.checkout
    } catch {
      return false
    }
  }
  snapshot(target: HarnessTarget): HarnessView | null {
    const entry = this.sessions.get(target.run)
    if (
      !entry ||
      !isDeepStrictEqual(target, entry.pulse.target) ||
      (entry.pulse.phase === 'completed' || entry.pulse.phase === 'unverifiable'
        ? this.now() - entry.seen >= retainedMs
        : !this.live(entry))
    ) {
      return null
    }
    const {
      phase,
      sessionId,
      executionDigest,
      tasks,
      reviews,
      maxStarts,
      maxMinutes,
      maxUsdCents,
      totalEstimatedUsdCents
    } = entry.pulse
    return structuredClone({
      target,
      ...(target.studioDigest ? { studioNext: entry.pulse.studioNext } : {}),
      phase,
      gap: entry.pulse.gap,
      ...entry.host,
      waitUntil: entry.pulse.waitUntil,
      next: entry.pulse.next,
      pauseReason: entry.pulse.pauseReason,
      attention: entry.pulse.attention,
      attentionTaskId: entry.pulse.attentionTaskId,
      modifiedFiles: entry.pulse.modifiedFiles,
      testResult: entry.pulse.testResult,
      sessionId,
      executionDigest,
      tasks,
      reviews,
      maxStarts,
      maxMinutes,
      maxUsdCents,
      totalEstimatedUsdCents,
      revision: entry.revision,
      queued: entry.pending?.type ?? entry.consuming ?? null,
      history: entry.history
    })
  }
  queue(input: HarnessRequest, valid: () => boolean) {
    const entry = this.sessions.get(input.target.run)
    if (
      input.type === 'status' ||
      !entry ||
      !valid() ||
      !this.live(entry) ||
      entry.pending ||
      entry.consuming ||
      input.sessionId !== entry.pulse.sessionId ||
      input.revision !== entry.revision ||
      !isDeepStrictEqual(input.target, entry.pulse.target) ||
      !allows(entry.pulse.phase, input.type)
    ) {
      return null
    }
    entry.pending = { type: input.type, valid }
    entry.revision = randomUUID()
    return this.snapshot(input.target)
  }
  pulse(input: HarnessPulse, authority: string, studioPath?: string, host?: HostInfo) {
    const { sessionId, seq, target, phase, tasks } = input
    const current = target.studioDigest && studioPath ? inspectStudioInput(studioPath) : undefined
    if (target.studioDigest && (!current || current.pbiDigest !== target.studioPbiDigest)) {
      throw new Error('Studio input unavailable')
    }
    const now = this.now()
    for (const [key, item] of this.sessions) {
      if (now - item.seen >= retainedMs) {
        this.sessions.delete(key)
      }
    }
    const prior = this.sessions.get(target.run)
    const continuing = prior?.pulse.sessionId === sessionId
    if (
      !authority ||
      (prior &&
        (prior.authority !== authority ||
          prior.checkout !== current?.checkout ||
          !sameBinding(prior.pulse, input))) ||
      (continuing
        ? seq !== prior.pulse.seq + 1
        : seq !== 1 || (prior && this.live(prior)) || (!prior && this.sessions.size >= 64))
    ) {
      throw new Error('Harness session unavailable')
    }
    const entry: Entry = continuing
      ? prior
      : {
          pulse: input,
          authority,
          checkout: current?.checkout,
          seen: now,
          revision: randomUUID(),
          history: []
        }
    // Only the heartbeat number may differ while a native decision is pending.
    const changed = !entry.history.length || !isDeepStrictEqual({ ...entry.pulse, seq }, input)
    const pending = entry.pending
    entry.pending = undefined
    const fresh = this.live(entry)
    if (!fresh) {
      entry.lease = undefined
      entry.approvedNode = undefined
    }
    const revision = entry.revision
    let command: HarnessAction | 'wait' = 'wait'
    if (
      pending &&
      (fresh || pending.type === 'pause') &&
      allows(phase, pending.type) &&
      (!changed || pending.type === 'pause') &&
      pending.valid() &&
      entry.revision === revision
    ) {
      command = pending.type
      if (command === 'start' || command === 'resume') {
        entry.lease = pending.valid
        entry.approvedNode = input.studioNext
      }
    }
    if (phase === 'running' && !entry.lease?.()) {
      command = 'pause'
    }
    if (
      command === 'pause' ||
      phase === 'completed' ||
      phase === 'unverifiable' ||
      phase === 'blocked' ||
      (phase === 'resumable' && command !== 'resume')
    ) {
      entry.lease = undefined
      entry.approvedNode = undefined
    }
    if (!fresh || changed || pending) {
      entry.revision = randomUUID()
    }
    if (changed) {
      entry.history.push({
        at: Date.now(),
        phase,
        completed: tasks.filter((t) => t.state === 'succeeded').length,
        total: tasks.length
      })
      entry.history = entry.history.slice(-32)
    }
    entry.host = host
    entry.pulse = input
    entry.consuming = command === 'wait' ? undefined : command
    entry.seen = now
    this.sessions.set(target.run, entry)
    return { sessionId, seq, command }
  }
}
export const harnessControl = new HarnessControl()
