import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { harnessReplySchema, type HarnessPulse } from '../../shared/harness/control'
import { previewBudget } from '../../shared/harness/preview'
import type { HandlerContext } from '../dispatch'
import { getRequiredStringFlag } from '../flags'
import { RuntimeClientError } from '../runtime/types'
import { connectionFailure, unavailable, type ConnectionProgress } from './connection-deadline'
import { DesktopApproval, desktopPlan, verifyEmptyRun } from './connection-approval'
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

export async function connectDesktop(
  context: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  execute: Execute
) {
  const progress: ConnectionProgress = {
    operation: 'orchestration.runCurrent',
    phase: 'binding',
    seq: 0
  }
  try {
    return await connect(context, plan, target, execute, progress)
  } catch (error) {
    connectionFailure(error, progress)
  }
}

async function connect(
  context: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  execute: Execute,
  progress: ConnectionProgress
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
  const binding = await pinCoordinator(
    client,
    target,
    from,
    () => 0,
    undefined,
    (operation) => {
      progress.operation = operation
    }
  )
  const studio = studioExecution(context, plan, target, binding)
  const approvalPlan = await desktopPlan(client, binding, progress, plan)
  const approval = new DesktopApproval(run, !!approvalPlan)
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
    gap?: HarnessPulse['gap'],
    timing?: { waitUntil: number; retryUntil?: number }
  ) {
    progress.operation = 'orchestration.harnessPulse'
    progress.phase = phase
    const seq = ++progress.seq
    const params: HarnessPulse = {
      protocol: 1,
      sessionId,
      seq,
      from: from!,
      generation: binding.pinned.generation,
      target: { run, worktree, maxParallel, digest: plan.digest, ...studio?.target },
      ...(studio && (phase === 'ready' || phase === 'resumable')
        ? { studioNext: phase === 'ready' ? plan.order[0] : report.next }
        : {}),
      executionDigest,
      phase,
      ...(approvalPlan && seq === 1 && { approvalPlan }),
      ...timing,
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
    progress.lastConfirmedPulse = { seq, phase }
    if (reply.data.refresh && !timing?.retryUntil) {
      unavailable('approval_invalidated')
    }
    return reply.data.refresh ? 'refresh' : reply.data.command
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
  if (!staged) {
    progress.operation = 'orchestration.taskList'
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
  while (true) {
    verifyPlan()
    progress.phase = staged ? 'status' : 'binding'
    progress.operation = 'status'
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
    const timing = approval.inspect(phase, state)
    const command = await pulse(phase, state, state?.resumeDigest, undefined, timing)
    approval.accept(phase, command, timing.retryUntil)
    if (command === 'refresh') {
      progress.phase = 'revalidate'
      if (!approvalPlan || (await desktopPlan(client, binding, progress, plan)) !== approvalPlan) {
        unavailable('approval_invalidated')
      }
      if (!staged) {
        await verifyEmptyRun(binding, target.checkpoint)
      }
      await binding.check()
      studio?.verify()
      verifyPlan()
      const checked = staged ? await execute(flags, 'status', control) : undefined
      approval.renew(phase, checked)
      continue
    }
    if (command === 'wait') {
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
    progress.phase = 'revalidate'
    await binding.check()
    studio?.verify()
    if (studio) {
      control.approvedNode = command === 'start' ? plan.order[0] : state?.next
      if (!control.approvedNode) {
        throw new Pause('approval_missing')
      }
    }
    approval.checkDeadline(phase)
    verifyPlan()
    const approved = new Map(flags)
    approved.set('approve', command === 'start' ? executionDigest : state!.resumeDigest!)
    progress.operation = command === 'start' ? 'supervise' : 'resume'
    progress.phase = 'running'
    const result = await execute(approved, progress.operation, control)
    if (result.status === 'workers_succeeded') {
      await pulse('completed', result)
      return result
    }
    if (result.status !== 'paused') {
      unavailable()
    }
    staged = true
    pauseReason =
      result.reason === 'start_limit' ||
      result.reason === 'desktop_pause' ||
      result.reason === 'human_input'
        ? result.reason
        : undefined
    approval.reset()
  }
}
