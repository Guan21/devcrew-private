import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessAction,
  HarnessPulse,
  HarnessRequest,
  HarnessTarget,
  HarnessView
} from '../../shared/harness/control'

type Entry = {
  pulse: HarnessPulse
  authority: string
  revision: string
  seen: number
  pending?: { type: HarnessAction; valid: () => boolean }
  lease?: () => boolean
  consuming?: HarnessAction
  history: HarnessView['history']
}
const liveMs = 12_000
const retainedMs = 2 * 60 * 60_000
function sameSession(a: HarnessPulse, b: HarnessPulse) {
  return (
    a.sessionId === b.sessionId &&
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
      entry.consuming = undefined
      entry.revision = randomUUID()
    }
  }
  private live(entry: Entry) {
    return this.now() - entry.seen < liveMs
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
      phase,
      gap: entry.pulse.gap,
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
  pulse(input: HarnessPulse, authority: string) {
    const { sessionId, seq, target, phase, tasks } = input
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
      (continuing
        ? prior.authority !== authority ||
          seq !== prior.pulse.seq + 1 ||
          !sameSession(prior.pulse, input)
        : seq !== 1 || (prior && this.live(prior)) || (!prior && this.sessions.size >= 64))
    ) {
      throw new Error('Harness session unavailable')
    }
    const entry: Entry = continuing
      ? prior
      : { pulse: input, authority, seen: now, revision: randomUUID(), history: [] }
    const changed =
      !entry.history.length ||
      entry.pulse.phase !== phase ||
      entry.pulse.resumeDigest !== input.resumeDigest ||
      !isDeepStrictEqual(entry.pulse.tasks, tasks) ||
      entry.pulse.totalEstimatedUsdCents !== input.totalEstimatedUsdCents
    const pending = entry.pending
    entry.pending = undefined
    const fresh = this.live(entry)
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
    entry.pulse = input
    entry.consuming = command === 'wait' ? undefined : command
    entry.seen = now
    this.sessions.set(target.run, entry)
    return { sessionId, seq, command }
  }
}
export const harnessControl = new HarnessControl()
