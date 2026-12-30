import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type {
  HarnessAction,
  HarnessApprovalNotice,
  HarnessPulse,
  HarnessRetryRequest,
  HarnessView
} from '../../shared/harness/control'
import { harnessPulseSchema } from '../../shared/harness/control'
import { parseHarness, type HarnessManifest } from '../../shared/harness/manifest'
import { previewBudget } from '../../shared/harness/preview'
export type HostInfo = Pick<HarnessView, 'runtimeId' | 'attentionSessionId'>
export type Entry = {
  host?: HostInfo
  manifest?: string
  retry?: () => boolean
  renewed?: boolean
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
export const liveMs = 12_000

export function projectEntry(entry: Entry): HarnessView {
  const target = entry.pulse.target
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
function approvalPhase({ phase }: HarnessPulse) {
  return phase === 'ready' || phase === 'resumable'
}

function workerNotice({ host, pulse, manifest }: Entry) {
  if (
    pulse.phase !== 'blocked' ||
    !manifest ||
    !host?.runtimeId?.trim() ||
    !host.attentionSessionId?.trim() ||
    (pulse.attention !== 'approval' && pulse.attention !== 'input') ||
    pulse.retryUntil !== undefined ||
    pulse.next !== undefined ||
    pulse.studioNext !== undefined ||
    !pulse.waitUntil ||
    pulse.waitUntil > Date.now() + 600_000 ||
    !harnessPulseSchema.safeParse(pulse).success
  ) {
    return false
  }
  const { tasks, attentionTaskId } = pulse
  const issued = tasks.filter((task) => task.dispatchId)
  const active = tasks.find((task) => task.taskId === attentionTaskId)
  if (
    !active ||
    active.state !== 'running' ||
    !active.dispatchId ||
    new Set(tasks.map((task) => task.taskId)).size !== tasks.length ||
    new Set(tasks.map((task) => task.id)).size !== tasks.length ||
    new Set(issued.map((task) => task.dispatchId)).size !== issued.length ||
    tasks.some(
      (task) =>
        task.state === 'starting' ||
        (task.state === 'queued' ? !!task.dispatchId : !task.dispatchId)
    ) ||
    tasks.filter((task) => task.state === 'running').length > pulse.target.maxParallel
  ) {
    return false
  }
  // The canonical manifest was parsed and digest-checked when this session was opened.
  const plan: HarnessManifest = JSON.parse(manifest)
  return plan.tasks.some((task) => task.id === active.id && task.agent === 'codex')
}

function invalid(): never {
  throw new Error('Harness approval unavailable')
}

export function checkApprovalPulse(
  input: HarnessPulse,
  manifest: string | undefined,
  prior: Entry | undefined,
  host: HostInfo | undefined,
  now: number
) {
  if (manifest !== undefined) {
    if (input.seq !== 1 || prior) {
      invalid()
    }
    const parsed = parseHarness(manifest, 'json')
    const budget = previewBudget(parsed)
    if (
      JSON.stringify(parsed) !== manifest ||
      createHash('sha256').update(manifest).digest('hex') !== input.target.digest ||
      budget.maxStarts !== input.maxStarts ||
      budget.maxMinutes !== input.maxMinutes ||
      budget.maxUsdCents !== input.maxUsdCents
    ) {
      invalid()
    }
  }
  if (prior?.manifest && prior.host?.runtimeId !== host?.runtimeId) {
    invalid()
  }
  const { retryUntil, waitUntil } = input
  const previous = prior?.pulse
  const wall = Date.now()
  if (retryUntil !== undefined || previous?.retryUntil !== undefined) {
    if (
      !prior?.manifest ||
      !host?.runtimeId ||
      now - prior.seen >= liveMs ||
      !previous ||
      !approvalPhase(input) ||
      !waitUntil ||
      !previous.waitUntil ||
      previous.waitUntil > wall ||
      prior.consuming ||
      !isDeepStrictEqual(
        { ...previous, seq: input.seq, waitUntil, retryUntil },
        { ...input, retryUntil }
      )
    ) {
      invalid()
    }
    if (retryUntil !== undefined) {
      if (
        prior.renewed ||
        retryUntil <= wall ||
        retryUntil > waitUntil + 120_000 ||
        previous.waitUntil !== waitUntil ||
        (previous.retryUntil !== undefined && previous.retryUntil !== retryUntil)
      ) {
        invalid()
      }
    } else if (
      !prior.renewed ||
      !previous.retryUntil ||
      previous.retryUntil <= wall ||
      waitUntil <= wall ||
      waitUntil > wall + 600_000
    ) {
      invalid()
    }
  } else if (
    prior?.manifest &&
    previous?.phase === input.phase &&
    (approvalPhase(input) || input.phase === 'blocked') &&
    previous.waitUntil !== waitUntil
  ) {
    invalid()
  }
}

export class ApprovalDiscovery {
  private readonly listeners = new Set<() => void>()
  constructor(
    private readonly sessions: Map<string, Entry>,
    private readonly now: () => number
  ) {}

  readonly onPendingChange = (listener: () => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  changed() {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // A detached desktop must not interrupt delivery of a coordinator reply.
      }
    }
  }

  private visible(entry: Entry) {
    const { waitUntil, retryUntil } = entry.pulse
    return (
      entry.manifest &&
      entry.host?.runtimeId &&
      !entry.pending &&
      !entry.consuming &&
      !entry.retry &&
      this.now() - entry.seen < liveMs &&
      waitUntil !== undefined &&
      (retryUntil === undefined
        ? Date.now() < waitUntil
        : !entry.renewed && Date.now() >= waitUntil && Date.now() < retryUntil) &&
      (approvalPhase(entry.pulse) || workerNotice(entry))
    )
  }

  readonly pending = (): HarnessApprovalNotice[] => {
    const result: HarnessApprovalNotice[] = []
    for (const entry of this.sessions.values()) {
      if (entry.manifest && this.visible(entry)) {
        const { retryUntil } = entry.pulse
        result.push({
          view: projectEntry(entry),
          manifest: entry.manifest,
          ...(retryUntil && { retryUntil })
        })
      }
    }
    return result
  }

  readonly requestRetry = (input: HarnessRetryRequest, valid: () => boolean) => {
    const entry = this.sessions.get(input.target.run)
    if (
      !entry?.pulse.retryUntil ||
      !approvalPhase(entry.pulse) ||
      !valid() ||
      !this.visible(entry) ||
      entry.revision !== input.revision ||
      entry.pulse.sessionId !== input.sessionId ||
      !isDeepStrictEqual(input.target, entry.pulse.target)
    ) {
      return false
    }
    entry.retry = valid
    entry.revision = randomUUID()
    this.changed()
    return true
  }
}
