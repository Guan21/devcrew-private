import { pinCoordinator } from './coordinator-binding'
import type { DesktopControl } from './connect'
import { studioExecution, type ModelReceipt } from './studio-execution'
import { schedulingBudget } from './budget'
import { assertAgentAllowedForBuildProfile } from '../../shared/corporate-build-profile'
import { supervisionFailure, supervisionMessage } from './supervision-failure'
import type { HarnessPulse } from '../../shared/harness/control'
import type { HandlerContext } from '../dispatch'
import { callOrchestrationMutation } from '../handlers/orchestration/mutation-request'
import { isDevCliInvocation } from '../handlers/orchestration/runtime-compatibility'
import { resolveCliBuildProfile } from '../packaged-build-profile'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime/types'
import type { HarnessPlan, ExecutionTarget } from './plan'
import {
  verifyReport,
  reviewDecision,
  repairBatch,
  type RepairBatch,
  type Review,
  type VerifiedReport,
  type Inbox
} from './repair'
import { Checkpoint, type Mode } from './checkpoint'
import {
  type Attempt,
  type Observation,
  requireProof,
  checkTask,
  InitialWorkerStatus,
  confirmLaunch,
  type Launch
} from './worker-proof'

type Staged = { tasks: { id: string; taskId: string | undefined }[] }
export type StagingGuard = {
  check: () => Promise<void>
  validate: (response: RuntimeRpcSuccess<unknown>) => void
}

export async function supervise(
  context: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  from: string,
  stage: (guard: StagingGuard, batch?: RepairBatch) => Promise<Staged>,
  mode: Mode = 'supervise',
  control?: DesktopControl,
  collect?: (receipt: VerifiedReport) => void
) {
  const { client, flags } = context
  const { run, worktree, maxParallel, budgetMs } = target
  const profile = resolveCliBuildProfile()
  for (const task of plan.manifest.tasks) {
    assertAgentAllowedForBuildProfile(task.agent, profile)
  }
  const budget = schedulingBudget(plan.manifest, budgetMs)
  const { timeLeft } = budget
  const attempts = new Map<string, Attempt>()
  const modelEvidence: ModelReceipt[] = []
  const reviews: Review[] = []
  const pinnedResults = new Map<string, string>()
  const tasks = new Map(plan.manifest.tasks.map((task) => [task.id, task]))
  const report = () => ({
    run,
    worktree,
    maxParallel,
    digest: plan.digest,
    executionDigest: target.executionDigest,
    ...(target.studioDigest ? { studioDigest: target.studioDigest, modelEvidence } : {}),
    ...budget.report(attempts, tasks),
    ...(plan.manifest.repair ? { reviews } : {}),
    tasks: [...attempts.values()]
  })
  let operation: NonNullable<HarnessPulse['gap']> = 'binding'
  try {
    const binding = await pinCoordinator(client, target, from, timeLeft, control?.verify)
    const { pinned, read, runtimeId, checkHistory, taskRows } = binding
    const { workspace } = pinned
    const studio = studioExecution(context, plan, target, binding)
    const startup = new InitialWorkerStatus(runtimeId)
    requireProof(!studio || mode === 'status' || control?.approvedNode, 'approval_missing')
    async function check() {
      await binding.check()
      studio?.verify()
    }
    const checkpoint = target.checkpoint
      ? new Checkpoint(
          target.checkpoint,
          [target.executionDigest, from, runtimeId, pinned],
          attempts
        )
      : undefined
    let recovering = mode !== 'supervise'
    const pauseAfter = recovering ? undefined : target.pauseAfter
    let rounds = 0
    async function append(batch?: RepairBatch) {
      checkpoint?.save(true)
      const staged = await stage({ check, validate: read }, batch)
      for (const extra of batch?.steps ?? []) {
        tasks.set(extra.id, extra)
      }
      for (const task of staged.tasks) {
        requireProof(task.taskId && !attempts.has(task.id), 'missing_task')
        attempts.set(task.id, { id: task.id, taskId: task.taskId, state: 'queued' })
      }
      checkpoint?.save(false)
    }
    if (recovering) {
      requireProof(checkpoint, 'checkpoint_required')
      operation = 'checkpoint'
      rounds = checkpoint.restore(plan, tasks)
      operation = 'dispatch_history'
      await checkHistory(attempts)
    } else {
      if (studio) {
        await taskRows(attempts)
        await checkHistory(attempts)
        await check()
      }
      checkpoint?.create()
      await append()
    }
    while (true) {
      operation = 'binding'
      await check()
      operation = 'task_list'
      const rows = await taskRows(attempts)
      let active = 0
      let next: Attempt | undefined
      for (const attempt of attempts.values()) {
        const task = tasks.get(attempt.id)!
        const row = rows.get(attempt.taskId)
        const deps = task.dependsOn.map((id) => attempts.get(id)!)
        checkTask(row, task, run, attempt, deps, pinnedResults, !!checkpoint, recovering)
        if (attempt.state === 'queued') {
          if (row.status === 'ready' && deps.every((dep) => dep.state === 'succeeded')) {
            next ??= attempt
          }
          continue
        }
        if (attempt.state === 'succeeded') {
          continue
        }
        operation = 'worker_read'
        const observed = read(
          await client.call<Observation>(
            'orchestration.workerShow',
            { dispatch: attempt.dispatchId },
            startup.timeout(attempt, timeLeft)
          )
        )
        const settled = startup.check(observed, attempt, run, workspace, worktree, task.agent)
        if (row.status === 'completed') {
          requireProof(settled, 'completion_unverified')
          const review = plan.manifest.repair && task.role === 'review'
          if (studio) {
            const proof = await studio.prove(attempt, observed, timeLeft)
            requireProof(
              !modelEvidence.some((item) => item.turnDigest === proof.turnDigest),
              'reused_model_evidence'
            )
            modelEvidence.push(proof)
          }
          if (recovering || review || studio) {
            requireProof(typeof row.result === 'string', 'review_evidence')
            operation = 'inbox'
            const inbox = read(
              await client.call<Inbox>('orchestration.inbox', {
                terminal: `run:${run}`,
                limit: 100
              })
            )
            const verified = verifyReport(run, attempt, observed, row.result, inbox)
            if (review) {
              reviews.push(reviewDecision(attempt, verified))
            }
            collect?.(verified)
            pinnedResults.set(row.id, row.result)
          }
          attempt.state = 'succeeded'
        } else {
          // A worker may have settled between taskList and workerShow. Re-read before advancing.
          active++
        }
      }
      timeLeft()
      const allDone = [...attempts.values()].every((t) => t.state === 'succeeded')
      const needsRepair = allDone && reviews.at(-1)?.verdict === 'repair'
      if (recovering) {
        requireProof(
          checkpoint &&
            reviews.length >= rounds &&
            reviews.slice(0, rounds).every((r) => r.verdict === 'repair'),
          'review_history'
        )
        operation = 'dispatch_history'
        await checkHistory(attempts)
        operation = 'binding'
        await check()
        requireProof(active || next || allDone, 'no_ready_task')
        if (needsRepair) {
          requireProof(reviews.length <= plan.manifest.repair!.maxRounds, 'repair_limit')
        }
        operation = 'checkpoint'
        const state = checkpoint.recovery(
          mode,
          flags.get('approve'),
          pinnedResults,
          needsRepair ? 'repair' : next?.id,
          active,
          studio ? modelEvidence : undefined
        )
        if (state) {
          return { ...report(), ...state }
        }
        recovering = false
        // Re-read the task set after checking historical receipts.
        continue
      }
      operation = 'control'
      if (control && (!allDone || needsRepair) && (await control.pause(report()))) {
        return { ...report(), status: 'paused', reason: 'desktop_pause' }
      }
      if (startup.waiting) {
        await startup.delay(timeLeft)
        continue
      }
      const batch = needsRepair
        ? repairBatch(plan.manifest, reviews.length, attempts, rows)
        : undefined
      const candidate = next ? tasks.get(next.id) : batch?.steps[0]
      const reason = candidate && budget.blocked(candidate)
      const atLimit =
        reason ||
        (pauseAfter && [...attempts.values()].filter((a) => a.dispatchId).length >= pauseAfter)
      if (atLimit && !active && (!allDone || needsRepair)) {
        return { ...report(), status: 'paused', ...(reason ? { reason } : {}) }
      }
      if (allDone) {
        operation = 'binding'
        await check()
        if (plan.manifest.repair) {
          const decision = reviews.at(-1)
          requireProof(
            decision && decision.taskId === [...attempts.values()].at(-1)?.taskId,
            'review_missing'
          )
          if (batch) {
            await append(batch)
            continue
          }
        }
        return { ...report(), status: 'workers_succeeded', acceptance: 'not_evaluated' }
      }
      if (!atLimit && next && active < maxParallel) {
        operation = 'binding'
        if (studio) {
          requireProof(control?.approvedNode === next.id, 'approval_changed')
          await checkHistory(attempts)
        }
        await check()
        const task = tasks.get(next.id)!
        checkpoint?.save(true)
        budget.reserve(task)
        next.state = 'starting'
        operation = 'worker_start'
        const launch = read(
          await callOrchestrationMutation<Launch>(client, flags, 'orchestration.workerStart', {
            run,
            task: next.taskId,
            from,
            worktree,
            agent: task.agent,
            ...(studio ? { model: studio.target.studioModel, requireModelEvidence: true } : {}),
            devMode: isDevCliInvocation()
          })
        )
        confirmLaunch(launch, next, run, attempts)
        if (control && !client.isRemote) {
          startup.watch(next)
        }
        checkpoint?.save(false)
        continue
      }
      requireProof(active > 0, 'no_ready_task')
      await new Promise((resolve) => setTimeout(resolve, Math.min(3000, timeLeft())))
    }
  } catch (error) {
    const failure = supervisionFailure(error, operation)
    const { gap } = failure
    if (gap && control && gap !== 'control' && gap !== 'binding') {
      await control.unverifiable(report(), gap).catch(() => undefined)
    }
    throw new RuntimeClientError('harness_supervision_paused', supervisionMessage(failure, run), {
      ...report(),
      ...failure
    })
  }
}
