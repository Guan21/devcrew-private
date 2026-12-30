import { isDeepStrictEqual } from 'node:util'
import { existsSync } from 'node:fs'
import { HARNESS_DESKTOP_APPROVAL_CAPABILITY } from '../../shared/protocol-version'
import { MAX_HARNESS_BYTES } from '../../shared/harness/manifest'
import type { RuntimeStatus } from '../../shared/runtime-types'
import type { HandlerContext } from '../dispatch'
import type { pinCoordinator } from './coordinator-binding'
import type { HarnessPlan } from './plan'
import {
  connectionDeadline,
  decisionExpired,
  unavailable,
  workerWaitDetails,
  workerWaitMessage,
  type ConnectionProgress,
  type WaitingPhase
} from './connection-deadline'

type Binding = Awaited<ReturnType<typeof pinCoordinator>>
const grace = 120_000

export async function desktopPlan(
  client: HandlerContext['client'],
  binding: Binding,
  progress: ConnectionProgress,
  plan: HarnessPlan
) {
  progress.operation = 'status.get'
  const status = binding.read(await client.call<RuntimeStatus>('status.get'))
  if (!status?.runtimeId || status.runtimeId !== binding.runtimeId) {
    unavailable('runtime_changed')
  }
  if (
    !Array.isArray(status.capabilities) ||
    !status.capabilities.includes(HARNESS_DESKTOP_APPROVAL_CAPABILITY)
  ) {
    return
  }
  const manifest = JSON.stringify(plan.manifest)
  if (Buffer.byteLength(manifest) > MAX_HARNESS_BYTES) {
    unavailable('plan_changed')
  }
  return manifest
}

export async function verifyEmptyRun(binding: Binding, checkpoint: string) {
  await binding.taskRows(new Map())
  await binding.checkHistory(new Map())
  if (existsSync(checkpoint)) {
    unavailable('approval_invalidated')
  }
}

// A grace window accepts a request for a new proposal only. It never extends the previous decision.
export class DesktopApproval {
  private deadline = connectionDeadline()
  private refreshed = false
  private firstAfterRefresh = false
  private last?: { phase: WaitingPhase; state: unknown }
  private notice = ''
  private readonly workerNotices = new Set<string>()
  constructor(
    private readonly run: string,
    private readonly supported: boolean
  ) {}

  reset() {
    this.deadline = connectionDeadline()
    this.last = undefined
    this.notice = ''
  }

  inspect(phase: WaitingPhase, state: unknown) {
    const proposal = { phase, state }
    if (this.last?.phase === 'blocked' && phase === 'resumable' && !this.deadline.expired()) {
      this.reset()
    }
    if (this.last?.phase === 'resumable' && phase === 'blocked') {
      unavailable('approval_invalidated')
    }
    const { waitUntil } = this.deadline
    if (this.deadline.expired()) {
      if (
        !this.supported ||
        this.refreshed ||
        phase === 'blocked' ||
        !this.last ||
        this.deadline.remaining() <= -grace ||
        Date.now() < waitUntil
      ) {
        decisionExpired(
          this.last?.phase ?? phase,
          this.run,
          phase === 'blocked' ? state : undefined
        )
      }
      if (!isDeepStrictEqual(this.last, proposal)) {
        unavailable('approval_invalidated')
      }
      return { waitUntil, retryUntil: waitUntil + grace }
    }
    if (this.firstAfterRefresh && !isDeepStrictEqual(this.last, proposal)) {
      unavailable('approval_invalidated')
    }
    this.last = structuredClone(proposal)
    return { waitUntil }
  }

  accept(phase: WaitingPhase, command: string, retryUntil?: number) {
    if (this.firstAfterRefresh && command !== 'wait') {
      unavailable('approval_invalidated')
    }
    this.firstAfterRefresh = false
    if (retryUntil) {
      if (this.deadline.remaining() <= -grace) {
        decisionExpired(phase)
      }
      if (command !== 'refresh' && command !== 'wait') {
        unavailable('approval_invalidated')
      }
    } else if (command === 'refresh') {
      unavailable('approval_invalidated')
    }
    if (command === 'wait') {
      this.notify(phase, !!retryUntil)
    }
  }

  renew(phase: WaitingPhase, state: unknown) {
    if (this.refreshed || !this.deadline.expired() || this.deadline.remaining() <= -grace) {
      decisionExpired(phase)
    }
    if (!isDeepStrictEqual(this.last, { phase, state })) {
      unavailable('approval_invalidated')
    }
    this.refreshed = true
    this.firstAfterRefresh = true
    this.notice = ''
    this.deadline = connectionDeadline()
  }
  checkDeadline(phase: WaitingPhase) {
    if (this.deadline.expired()) {
      decisionExpired(phase)
    }
  }

  private notify(phase: WaitingPhase, expired: boolean) {
    const seconds = Math.ceil((this.deadline.remaining() + (expired ? grace : 0)) / 1000)
    if (seconds <= 0) {
      return
    }
    const notice = `${expired ? 'retry' : phase}-${Math.ceil(seconds / 60)}`
    if (this.notice !== notice) {
      this.notice = notice
      this.workerNotices.clear()
    } else if (phase !== 'blocked') {
      return
    }
    const remaining = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
    if (phase === 'blocked') {
      const action = workerWaitMessage(workerWaitDetails(this.run, this.last?.state))
      if (this.workerNotices.has(action) || this.workerNotices.size >= 4) {
        return
      }
      this.workerNotices.add(action)
      console.error(
        `DevCrew ${this.run} - ${action} ${remaining} remaining. After the wait expires, check the Run and checkpoint before reconnecting. Do not repeat dispatches.`
      )
      return
    }
    const action = expired
      ? 'Approval expired. Request a fresh decision in the desktop.'
      : phase === 'ready'
        ? 'Waiting for desktop start approval.'
        : 'Waiting for desktop resume approval.'
    console.error(
      `DevCrew ${this.run} - ${action} ${remaining} remaining. Open Automations > Harness. Terminal permission only runs the connection command. Review the separate native confirmation.`
    )
  }
}
