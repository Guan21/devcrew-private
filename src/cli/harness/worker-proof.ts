import type { HarnessPulse } from '../../shared/harness/control'
import type { HarnessManifest } from '../../shared/harness/manifest'
import type { TaskRow } from './coordinator-binding'

export type Attempt = {
  id: string
  taskId: string
  dispatchId?: string
  state: 'queued' | 'starting' | 'running' | 'succeeded'
}
type Selection = { agent: string | null; model: string | null }
export type Observation = {
  dispatch: { id: string; runId: string; taskId: string; status: string; assigneeHandle?: string }
  worker: {
    dispatchId: string
    state: string
    stage: string
    worktreeId: string
    runtimeEpoch?: string | null
    agentTerminalHandle?: string | null
    startOptions: {
      agent: string
      worktree: string
      mode?: { mode: string }
      launch?: { requested: Selection; effective: Selection | null }
    }
    modelEvidence?: {
      source: 'codex_app_server'
      dispatchId: string
      agent: 'codex'
      model: string
      turnId: string
      outputTokens: number
    }
  }
  observation?: { agentWait?: unknown; status: string; exactWorker: boolean }
  projection: {
    outcome: string
    host: { kind: string }
    workspace: { id: string }
    dispatchId: string
    runId: string
    taskId: string
    liveness: { verdict: string; reason?: string }
    attention: { requiresAction: boolean; categories: string[] }
  }
}

export class Pause extends Error {}
export class UnverifiableWorker extends Pause {
  constructor(readonly gap: NonNullable<HarnessPulse['gap']>) {
    super('worker_unverifiable')
  }
}
export function requireProof(value: unknown, reason: string): asserts value {
  if (!value) {
    throw new Pause(reason)
  }
}

export function checkTask(
  row: TaskRow | undefined,
  task: HarnessManifest['tasks'][number],
  run: string,
  attempt: Attempt,
  deps: Attempt[],
  pinnedResults: Map<string, string>,
  checkpointed: boolean,
  recovering: boolean
): asserts row is TaskRow {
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
        (!checkpointed || row.result == null),
      'unexpected_dispatch'
    )
  } else if (attempt.state === 'succeeded') {
    requireProof(row.status === 'completed', 'task_changed')
    if (pinnedResults.has(row.id)) {
      requireProof(row.result === pinnedResults.get(row.id), 'review_changed')
    }
  } else {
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
  }
}

export function checkObservation(
  value: Observation,
  attempt: Attempt,
  run: string,
  workspace: string,
  selector: string,
  agent: string
) {
  const { worker, dispatch, projection, observation } = value
  const id = attempt.dispatchId
  requireProof(
    dispatch?.id === id &&
      dispatch.runId === run &&
      dispatch.taskId === attempt.taskId &&
      worker?.dispatchId === id &&
      worker.worktreeId === workspace &&
      worker.startOptions?.agent === agent &&
      worker.startOptions.worktree === selector &&
      projection?.dispatchId === id &&
      projection.host?.kind === 'local' &&
      projection.workspace?.id === workspace &&
      projection.taskId === attempt.taskId &&
      projection.runId === run,
    'worker_identity'
  )
  const categories = projection.attention?.categories
  requireProof(Array.isArray(categories), 'missing_observation')
  requireProof(
    !observation?.agentWait &&
      !categories.some((c) => ['approval', 'input', 'guidance'].includes(c)),
    'human_input'
  )
  if (worker.state === 'succeeded') {
    requireProof(
      worker.stage === 'settled' &&
        dispatch.status === 'completed' &&
        projection.outcome === 'succeeded' &&
        projection.attention.requiresAction === false &&
        categories.every((c) => c === 'root_completion'),
      'inconsistent_completion'
    )
    return true
  }
  requireProof(worker.state === 'ready' && dispatch.status === 'dispatched', 'worker_not_running')
  if (observation?.exactWorker !== true) {
    throw new UnverifiableWorker('identity')
  }
  if (observation.status !== 'live') {
    throw new UnverifiableWorker('terminal')
  }
  if (projection.outcome !== 'in_progress') {
    throw new UnverifiableWorker('outcome')
  }
  if (projection.liveness?.verdict !== 'live') {
    const reason = projection.liveness?.reason
    throw new UnverifiableWorker(
      reason === 'missing_status' || reason === 'stale_status' ? reason : 'liveness'
    )
  }
  if (categories.length || projection.attention.requiresAction !== false) {
    throw new UnverifiableWorker('attention')
  }
  return false
}

// A structured worker can accept input before the first provider status reaches the fleet.
export class InitialWorkerStatus {
  private attempt?: Attempt
  private handle?: string
  private until = 0
  private retries = 0

  constructor(private readonly runtimeId: string | undefined) {}

  watch(attempt: Attempt) {
    this.attempt = attempt
    this.until = performance.now() + 4_000
    this.retries = 0
    this.handle = undefined
  }

  get waiting() {
    return this.attempt !== undefined && this.handle !== undefined
  }

  private remaining(timeLeft: () => number) {
    const left = Math.min(timeLeft(), this.until - performance.now())
    if (left <= 0) {
      throw new UnverifiableWorker('missing_status')
    }
    return left
  }

  timeout(attempt: Attempt, timeLeft: () => number) {
    if (this.waiting && this.attempt === attempt) {
      return { timeoutMs: Math.ceil(this.remaining(timeLeft)) }
    }
    return undefined
  }

  async delay(timeLeft: () => number) {
    const ms = Math.min(900, this.remaining(timeLeft))
    await new Promise((resolve) => setTimeout(resolve, ms))
  }

  check(...args: Parameters<typeof checkObservation>) {
    const [value, attempt] = args
    if (this.attempt !== attempt) {
      return checkObservation(...args)
    }

    const { worker, dispatch, projection } = value
    const handle = dispatch?.assigneeHandle
    const structured =
      !!this.runtimeId &&
      worker?.runtimeEpoch === this.runtimeId &&
      worker.startOptions?.mode?.mode === 'structured' &&
      worker.startOptions.agent === 'codex' &&
      typeof handle === 'string' &&
      !!handle &&
      worker.agentTerminalHandle === handle
    if (this.waiting) {
      requireProof(structured && this.handle === handle, 'worker_identity')
      if (performance.now() >= this.until) {
        throw new UnverifiableWorker('missing_status')
      }
    }
    try {
      const settled = checkObservation(...args)
      this.attempt = undefined
      return settled
    } catch (error) {
      if (
        !(error instanceof UnverifiableWorker) ||
        error.gap !== 'missing_status' ||
        !structured ||
        worker.stage !== 'input_accepted' ||
        projection.liveness.verdict !== 'unverifiable' ||
        projection.attention.requiresAction !== true ||
        projection.attention.categories.length !== 1 ||
        projection.attention.categories[0] !== 'unverifiable' ||
        performance.now() >= this.until ||
        this.retries >= 3
      ) {
        throw error
      }
      this.handle = handle
      this.retries++
      return false
    }
  }
}

export type Launch = {
  runId: string
  taskId: string
  dispatchId: string
  state: string
  workerOutcome?: string
}

export function confirmLaunch(
  launch: Launch,
  next: Attempt,
  run: string,
  attempts: Map<string, Attempt>
) {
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
}
