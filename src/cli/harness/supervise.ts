import { assertAgentAllowedForBuildProfile } from '../../shared/corporate-build-profile'
import { isOrchestrationRetryRequestId } from '../../shared/orchestration-retry-request-id'
import type { RuntimeWorktreeRecord } from '../../shared/runtime-worktree-contracts'
import { canonicalWorktreeIdentity } from '../../shared/worktree/identity'
import type { HandlerContext } from '../dispatch'
import { callOrchestrationMutation } from '../handlers/orchestration/mutation-request'
import { isDevCliInvocation } from '../handlers/orchestration/runtime-compatibility'
import { resolveCliBuildProfile } from '../packaged-build-profile'
import { RuntimeClientError, type RuntimeRpcSuccess } from '../runtime/types'
import type { HarnessPlan, ExecutionTarget } from './plan'
import { reviewDecision, repairBatch, type RepairBatch, type Review, type Inbox } from './repair'
import {
  type Attempt,
  type Observation,
  Pause,
  requireProof,
  checkObservation
} from './worker-proof'

type Binding = { run: { id: string; legacy: number; consumer_generation: number } | null }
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
type GateList = { runId: string; count: number; gates: unknown[] }
type Launch = {
  runId: string
  taskId: string
  dispatchId: string
  state: string
  workerOutcome?: string
}
export type StagingGuard = {
  check: () => Promise<void>
  validate: (response: RuntimeRpcSuccess<unknown>) => void
}

export async function supervise(
  { client, flags }: HandlerContext,
  plan: HarnessPlan,
  target: ExecutionTarget,
  from: string,
  stage: (guard: StagingGuard, batch?: RepairBatch) => Promise<Staged>
) {
  const { run, worktree, maxParallel, budgetMs } = target
  const profile = resolveCliBuildProfile()
  for (const task of plan.manifest.tasks) {
    assertAgentAllowedForBuildProfile(task.agent, profile)
  }
  const start = performance.now()
  function timeLeft() {
    const left = budgetMs - (performance.now() - start)
    requireProof(left > 0, 'timeout')
    return left
  }
  const attempts = new Map<string, Attempt>()
  const reviews: Review[] = []
  const reviewResults = new Map<string, string>()
  const tasks = new Map(plan.manifest.tasks.map((task) => [task.id, task]))
  const report = () => ({
    run,
    digest: plan.digest,
    executionDigest: target.executionDigest,
    ...(plan.manifest.repair ? { reviews } : {}),
    tasks: [...attempts.values()]
  })
  let runtimeId: string | undefined
  function read<T>(response: RuntimeRpcSuccess<T>): T {
    const id = response._meta?.runtimeId
    requireProof(id && (!runtimeId || id === runtimeId), 'runtime_changed')
    runtimeId = id
    return response.result
  }
  async function binding() {
    timeLeft()
    const current = read(await client.call<Binding>('orchestration.runCurrent', { from })).run
    requireProof(
      current?.id === run &&
        current.legacy === 0 &&
        Number.isSafeInteger(current.consumer_generation),
      'run_changed'
    )
    const tree = read(
      await client.call<{ worktree: RuntimeWorktreeRecord }>('worktree.show', { worktree })
    ).worktree
    requireProof(
      tree?.id &&
        tree.hostId === 'local' &&
        tree.isBare === false &&
        tree.isMainWorktree === false &&
        tree.identity?.executionHostId === 'local' &&
        tree.identity.instanceId &&
        `identity:${tree.identity.key}` === worktree &&
        canonicalWorktreeIdentity({ ...tree.identity, worktreeId: tree.id }) === tree.identity.key,
      'workspace_changed'
    )
    const gates = read(await client.call<GateList>('orchestration.gateList', { run }))
    requireProof(
      gates.runId === run &&
        gates.count === 0 &&
        Array.isArray(gates.gates) &&
        gates.gates.length === 0,
      'decision_gate'
    )
    return { workspace: tree.id, generation: current.consumer_generation }
  }
  try {
    const pinned = await binding()
    async function check() {
      const current = await binding()
      requireProof(
        current.workspace === pinned.workspace && current.generation === pinned.generation,
        'binding_changed'
      )
      timeLeft()
    }
    async function append(batch?: RepairBatch) {
      const staged = await stage({ check, validate: read }, batch)
      for (const extra of batch?.steps ?? []) {
        tasks.set(extra.id, extra)
      }
      for (const task of staged.tasks) {
        requireProof(task.taskId && !attempts.has(task.id), 'missing_task')
        attempts.set(task.id, { id: task.id, taskId: task.taskId, state: 'queued' })
      }
    }
    await append()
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
            (row.status === 'pending' || row.status === 'ready') && !row.dispatch_id,
            'unexpected_dispatch'
          )
          if (row.status === 'ready' && deps.every((dep) => dep.state === 'succeeded')) {
            next ??= attempt
          }
          continue
        }
        if (attempt.state === 'succeeded') {
          requireProof(row.status === 'completed', 'task_changed')
          if (reviewResults.has(row.id)) {
            requireProof(row.result === reviewResults.get(row.id), 'review_changed')
          }
          continue
        }
        requireProof(
          row.status === 'completed' ||
            (row.status === 'dispatched' && row.dispatch_id === attempt.dispatchId),
          'task_dispatch_changed'
        )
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
          if (plan.manifest.repair && task.role === 'review') {
            requireProof(typeof row.result === 'string', 'review_evidence')
            const inbox = read(
              await client.call<Inbox>('orchestration.inbox', {
                terminal: `run:${run}`,
                limit: 100
              })
            )
            reviews.push(reviewDecision(run, attempt, observed, row.result, inbox))
            reviewResults.set(row.id, row.result)
          }
          attempt.state = 'succeeded'
        } else {
          // A worker may have settled between taskList and workerShow. Re-read before advancing.
          active++
        }
      }
      timeLeft()
      if ([...attempts.values()].every((t) => t.state === 'succeeded')) {
        await check()
        if (plan.manifest.repair) {
          const decision = reviews.at(-1)
          requireProof(
            decision && decision.taskId === [...attempts.values()].at(-1)?.taskId,
            'review_missing'
          )
          if (decision.verdict === 'repair') {
            await append(repairBatch(plan.manifest, reviews.length, attempts, rows))
            continue
          }
        }
        return { ...report(), status: 'workers_succeeded', acceptance: 'not_evaluated' }
      }
      if (next && active < maxParallel) {
        await check()
        const task = tasks.get(next.id)!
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
        requireProof(
          launch.runId === run &&
            launch.taskId === next.taskId &&
            /^ctx_[a-zA-Z0-9_-]+$/.test(launch.dispatchId) &&
            ![...attempts.values()].some((item) => item.dispatchId === launch.dispatchId),
          'launch_identity'
        )
        next.dispatchId = launch.dispatchId
        requireProof(
          launch.state === 'ready' &&
            (launch.workerOutcome === undefined || launch.workerOutcome === 'succeeded'),
          'launch_unconfirmed'
        )
        next.state = 'running'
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
