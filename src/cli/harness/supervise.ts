import { pinCoordinator } from './coordinator-binding'
import { schedulingBudget } from './budget'
import { assertAgentAllowedForBuildProfile } from '../../shared/corporate-build-profile'
import { isOrchestrationRetryRequestId } from '../../shared/orchestration-retry-request-id'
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
  type Inbox
} from './repair'
import { Checkpoint, type Mode } from './checkpoint'
import {
  type Attempt,
  type Observation,
  Pause,
  requireProof,
  checkObservation,
  confirmLaunch,
  type Launch
} from './worker-proof'

type Staged = { tasks: { id: string; taskId: string | undefined }[] }
type TaskRow = {
  id: string
  run_id: string
  status: string
  task_title: string
  spec: string
  deps: string
  dispatch_id?: string
  result?: string | null
}
type TaskList = { runId: string; legacyReadOnly: boolean; count: number; tasks: TaskRow[] }
export type StagingGuard = {
  check: () => Promise<void>
  validate: (response: RuntimeRpcSuccess<unknown>) => void
}

export async function supervise(
  { client, flags }: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  from: string,
  stage: (guard: StagingGuard, batch?: RepairBatch) => Promise<Staged>,
  mode: Mode = 'supervise'
) {
  const { run, worktree, maxParallel, budgetMs } = target
  const profile = resolveCliBuildProfile()
  for (const task of plan.manifest.tasks) {
    assertAgentAllowedForBuildProfile(task.agent, profile)
  }
  const budget = schedulingBudget(plan.manifest, budgetMs)
  const { timeLeft } = budget
  const attempts = new Map<string, Attempt>()
  const reviews: Review[] = []
  const pinnedResults = new Map<string, string>()
  const tasks = new Map(plan.manifest.tasks.map((task) => [task.id, task]))
  const report = () => ({
    run,
    worktree,
    maxParallel,
    digest: plan.digest,
    executionDigest: target.executionDigest,
    ...budget.report(attempts, tasks),
    ...(plan.manifest.repair ? { reviews } : {}),
    tasks: [...attempts.values()]
  })
  try {
    const { pinned, check, read, runtimeId, checkHistory } = await pinCoordinator(
      client,
      target,
      from,
      timeLeft
    )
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
      rounds = checkpoint.restore(plan, tasks)
      await checkHistory(attempts)
    } else {
      checkpoint?.create()
      await append()
    }
    while (true) {
      await check()
      const list = read(await client.call<TaskList>('orchestration.taskList', { run }))
      requireProof(
        list.runId === run &&
          list.legacyReadOnly === false &&
          list.count === attempts.size &&
          list.tasks.length === attempts.size,
        'task_set_changed'
      )
      const rows = new Map(list.tasks.map((row) => [row.id, row]))
      let active = 0
      let next: Attempt | undefined
      for (const attempt of attempts.values()) {
        const task = tasks.get(attempt.id)!
        const row = rows.get(attempt.taskId)
        const deps = task.dependsOn.map((id) => attempts.get(id)!)
        requireProof(
          row?.run_id === run &&
            row.spec === task.spec &&
            row.task_title === `[${task.role}] ${task.id}` &&
            JSON.stringify(JSON.parse(row.deps)) === JSON.stringify(deps.map((dep) => dep.taskId)),
          'task_changed'
        )
        requireProof(!['blocked', 'failed'].includes(row.status), 'task_blocked_or_failed')
        if (attempt.state === 'queued') {
          requireProof(
            (row.status === 'pending' || row.status === 'ready') &&
              !row.dispatch_id &&
              (!checkpoint || row.result == null),
            'unexpected_dispatch'
          )
          if (row.status === 'ready' && deps.every((dep) => dep.state === 'succeeded')) {
            next ??= attempt
          }
          continue
        }
        if (attempt.state === 'succeeded') {
          requireProof(row.status === 'completed', 'task_changed')
          if (pinnedResults.has(row.id)) {
            requireProof(row.result === pinnedResults.get(row.id), 'review_changed')
          }
          continue
        }
        requireProof(
          row.status === 'completed' ||
            (row.status === 'dispatched' && row.dispatch_id === attempt.dispatchId),
          'task_dispatch_changed'
        )
        if (recovering) {
          requireProof(
            deps.every((dep) => dep.state === 'succeeded'),
            'dependency_unverified'
          )
        }
        const observed = read(
          await client.call<Observation>('orchestration.workerShow', {
            dispatch: attempt.dispatchId
          })
        )
        const settled = checkObservation(
          observed,
          attempt,
          run,
          pinned.workspace,
          worktree,
          task.agent
        )
        if (row.status === 'completed') {
          requireProof(settled, 'completion_unverified')
          const review = plan.manifest.repair && task.role === 'review'
          if (recovering || review) {
            requireProof(typeof row.result === 'string', 'review_evidence')
            const inbox = read(
              await client.call<Inbox>('orchestration.inbox', {
                terminal: `run:${run}`,
                limit: 100
              })
            )
            if (review) {
              reviews.push(reviewDecision(run, attempt, observed, row.result, inbox))
            } else {
              verifyReport(run, attempt, observed, row.result, inbox)
            }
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
        await checkHistory(attempts)
        await check()
        requireProof(active || next || allDone, 'no_ready_task')
        if (needsRepair) {
          requireProof(reviews.length <= plan.manifest.repair!.maxRounds, 'repair_limit')
        }
        const state = checkpoint.recovery(
          mode,
          flags.get('approve'),
          pinnedResults,
          needsRepair ? 'repair' : next?.id,
          active
        )
        if (state) {
          return { ...report(), ...state }
        }
        recovering = false
        // Re-read the task set after checking historical receipts.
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
        await check()
        const task = tasks.get(next.id)!
        checkpoint?.save(true)
        budget.reserve(task)
        next.state = 'starting'
        const launch = read(
          await callOrchestrationMutation<Launch>(client, flags, 'orchestration.workerStart', {
            run,
            task: next.taskId,
            from,
            worktree,
            agent: task.agent,
            devMode: isDevCliInvocation()
          })
        )
        confirmLaunch(launch, next, run, attempts)
        checkpoint?.save(false)
        continue
      }
      requireProof(active > 0, 'no_ready_task')
      await new Promise((resolve) => setTimeout(resolve, Math.min(3000, timeLeft())))
    }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'harness_staging_incomplete') {
      throw error
    }
    const data = error instanceof RuntimeClientError ? error.data : undefined
    const requestId =
      data && typeof data === 'object' && 'orchestrationRequestId' in data
        ? data.orchestrationRequestId
        : undefined
    const reason = error instanceof Pause ? error.message : 'runtime_unverified'
    throw new RuntimeClientError(
      'harness_supervision_paused',
      `Supervision stopped (${reason}). Inspect Run ${run} before recovery. Active workers may continue.`,
      {
        ...report(),
        reason,
        ...(isOrchestrationRetryRequestId(requestId) ? { requestId } : {})
      }
    )
  }
}
