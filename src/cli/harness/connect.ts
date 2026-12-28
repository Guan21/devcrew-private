import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { harnessReplySchema, type HarnessPulse } from '../../shared/harness/control'
import { previewBudget } from '../../shared/harness/preview'
import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { connectionDeadline, decisionExpired, type WaitingPhase } from './connection-deadline'
import { pinCoordinator } from './coordinator-binding'
import { readHarnessPlan, type ExecutionTarget, type HarnessPlan } from './plan'
import type { Mode } from './checkpoint'
import type { Attempt } from './worker-proof'
import { studioExecution } from './studio-execution'
import { Pause } from './worker-proof'

type Progress = Pick<
  HarnessPulse,
  'attention' | 'attentionTaskId' | 'modifiedFiles' | 'testResult'
> & {
  next?: string
  tasks: Attempt[]
  reviews?: HarnessPulse['reviews']
  budget?: { totalEstimatedUsdCents?: number }
}
type Report = Progress & { status: string; reason?: string; resumeDigest?: string }
export type DesktopControl = {
  approvedNode?: string
  verify: (runtimeId: string | undefined, pinned: { workspace: string; generation: number }) => void
  pause: (report: Progress) => Promise<boolean>
  unverifiable: (report: Progress, gap: NonNullable<HarnessPulse['gap']>) => Promise<void>
}
type Execute = (
  flags: HandlerContext['flags'],
  mode: Mode,
  control: DesktopControl
) => Promise<Report>

const failures = {
  coordinator_disconnected: 'The coordinator lost contact with the local runtime.',
  runtime_changed: 'The active runtime changed.',
  binding_changed: 'The coordinator, Run generation or worktree changed.',
  approval_invalidated: 'The approved session or execution binding changed.',
  plan_changed: 'The execution plan changed or is unavailable.'
}

function unavailable(reason?: keyof typeof failures): never {
  throw new RuntimeClientError(
    'harness_control_unavailable',
    `${reason ? failures[reason] : 'Local coordinator or desktop approval unavailable.'} Check the Run and checkpoint before reconnecting. Active workers may continue.`,
    reason ? { reason } : undefined
  )
}

export async function connectDesktop(
  context: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  execute: Execute
) {
  try {
    return await connect(context, plan, target, execute)
  } catch (error) {
    if (error instanceof Pause) {
      if (error.message === 'runtime_changed') {
        unavailable('runtime_changed')
      }
      if (['run_changed', 'binding_changed', 'workspace_changed'].includes(error.message)) {
        unavailable('binding_changed')
      }
    }
    if (error instanceof RuntimeClientError) {
      if (error.code === 'harness_runtime_mismatch') {
        unavailable('runtime_changed')
      }
      if (['runtime_timeout', 'runtime_unavailable'].includes(error.code)) {
        unavailable('coordinator_disconnected')
      }
      if (error.code === 'consumer_fenced') {
        unavailable('approval_invalidated')
      }
    }
    throw error
  }
}

async function connect(
  context: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  execute: Execute
) {
  const { client, flags, cwd } = context
  const from = process.env.ORCA_TERMINAL_HANDLE
  if (
    !from ||
    process.env.ORCA_CLI_CWD ||
    client.isRemote ||
    !target.checkpoint ||
    target.pauseAfter ||
    flags.has('approve') ||
    getRequiredStringFlag(flags, 'digest') !== plan.digest
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use the reviewed digest, a checkpoint and the bound local coordinator.'
    )
  }
  const { run, worktree, maxParallel, executionDigest } = target
  const file = getRequiredStringFlag(flags, 'file')
  const sessionId = randomUUID()
  const limit = previewBudget(plan.manifest)
  const binding = await pinCoordinator(client, target, from, () => 0)
  const studio = studioExecution(context, plan, target, binding)
  let seq = 0
  let deadline = connectionDeadline()
  let pauseReason: HarnessPulse['pauseReason']
  function verifyPlan() {
    try {
      if (readHarnessPlan(cwd, file).digest === plan.digest) {
        return
      }
    } catch {
      // An unreadable proposal cannot retain an earlier approval.
    }
    unavailable('plan_changed')
  }
  async function pulse(
    phase: HarnessPulse['phase'],
    report: Progress = { tasks: [] },
    resumeDigest?: string,
    gap?: HarnessPulse['gap']
  ) {
    const params: HarnessPulse = {
      protocol: 1,
      sessionId,
      seq: ++seq,
      from: from!,
      generation: binding.pinned.generation,
      target: { run, worktree, maxParallel, digest: plan.digest, ...studio?.target },
      ...(studio && (phase === 'ready' || phase === 'resumable')
        ? { studioNext: phase === 'ready' ? plan.order[0] : report.next }
        : {}),
      executionDigest,
      phase,
      ...(['ready', 'resumable', 'blocked'].includes(phase) && { waitUntil: deadline.waitUntil }),
      ...(phase === 'ready'
        ? { next: plan.order[0] }
        : phase === 'resumable'
          ? { next: report.next, pauseReason }
          : {}),
      ...(phase === 'blocked' && {
        attention: report.attention,
        attentionTaskId: report.attentionTaskId,
        pauseReason
      }),
      modifiedFiles: report.modifiedFiles,
      testResult: report.testResult,
      resumeDigest,
      gap,
      tasks: gap
        ? report.tasks.map((task) =>
            task.state === 'running' || task.state === 'starting'
              ? { ...task, state: 'unverifiable' }
              : task
          )
        : report.tasks,
      reviews: report.reviews,
      maxStarts: limit.maxStarts,
      maxMinutes: limit.maxMinutes,
      maxUsdCents: limit.maxUsdCents,
      totalEstimatedUsdCents: report.budget?.totalEstimatedUsdCents
    }
    const reply = harnessReplySchema.safeParse(
      binding.read(await client.call('orchestration.harnessPulse', params, { timeoutMs: 5000 }))
    )
    if (
      !reply.success ||
      reply.data.sessionId !== sessionId ||
      reply.data.seq !== seq ||
      reply.data.studioDigest !== target.studioDigest
    ) {
      unavailable('approval_invalidated')
    }
    return reply.data.command
  }
  const control: DesktopControl = {
    async unverifiable(report, gap) {
      await pulse('unverifiable', report, undefined, gap)
    },
    verify(runtimeId, pinned) {
      if (runtimeId !== binding.runtimeId) {
        unavailable('runtime_changed')
      }
      if (
        pinned.workspace !== binding.pinned.workspace ||
        pinned.generation !== binding.pinned.generation
      ) {
        unavailable('binding_changed')
      }
    },
    async pause(report) {
      verifyPlan()
      const action = await pulse('running', report)
      if (action !== 'wait' && action !== 'pause') {
        unavailable()
      }
      return action === 'pause'
    }
  }
  let staged = existsSync(target.checkpoint)
  let waiting: WaitingPhase | undefined
  if (!staged) {
    const listing = binding.read(
      await client.call<{ runId: string; count: number; tasks: unknown[] }>(
        'orchestration.taskList',
        { run }
      )
    )
    if (listing.runId !== run || listing.count !== 0 || listing.tasks.length !== 0) {
      unavailable()
    }
  }
  while (!deadline.expired()) {
    verifyPlan()
    if (studio && !staged) {
      await binding.taskRows(new Map())
      await binding.checkHistory(new Map())
      await binding.check()
      studio.verify()
    }
    const state = staged ? await execute(flags, 'status', control) : undefined
    if (state?.status === 'workers_succeeded') {
      await pulse('completed', state)
      return state
    }
    const phase = !state ? 'ready' : state.status === 'running' ? 'blocked' : 'resumable'
    if (phase === 'resumable' && (state?.status !== 'resumable' || !state.resumeDigest)) {
      unavailable()
    }
    if (deadline.expired()) {
      decisionExpired(waiting ?? phase)
    }
    if (waiting === 'blocked' && phase === 'resumable') {
      // Worker progress and the next approval have separate, bounded clocks.
      deadline = connectionDeadline()
    }
    if (waiting === 'resumable' && phase === 'blocked') {
      unavailable('approval_invalidated')
    }
    const command = await pulse(phase, state, state?.resumeDigest)
    if (command === 'wait') {
      waiting = phase
      await delay(1800)
      continue
    }
    if (
      !(
        (phase === 'ready' && command === 'start') ||
        (phase === 'resumable' && command === 'resume')
      )
    ) {
      unavailable()
    }
    await binding.check()
    studio?.verify()
    if (studio) {
      control.approvedNode = command === 'start' ? plan.order[0] : state?.next
      if (!control.approvedNode) {
        throw new Pause('approval_missing')
      }
    }
    if (deadline.expired()) {
      decisionExpired(phase)
    }
    verifyPlan()
    const approved = new Map(flags)
    approved.set('approve', command === 'start' ? executionDigest : state!.resumeDigest!)
    const result = await execute(approved, command === 'start' ? 'supervise' : 'resume', control)
    if (result.status === 'workers_succeeded') {
      await pulse('completed', result)
      return result
    }
    if (result.status !== 'paused') {
      unavailable()
    }
    staged = true
    waiting = undefined
    pauseReason =
      result.reason === 'start_limit' ||
      result.reason === 'desktop_pause' ||
      result.reason === 'human_input'
        ? result.reason
        : undefined
    deadline = connectionDeadline()
  }
  if (waiting) {
    decisionExpired(waiting)
  }
  unavailable()
}
