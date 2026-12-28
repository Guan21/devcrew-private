import type { HarnessPulse } from '../../shared/harness/control'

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
    completionEvidence?: {
      source: 'worker_report'
      runId: string
      taskId: string
      dispatchId: string
      messageId: string
    }
    modelEvidence?: {
      test?: {
        command: string
        exitCode: number
        outputSha256: string
        passed: number
        failed: number
      }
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

function checkIdentity(
  value: Observation,
  attempt: Attempt,
  run: string,
  workspace: string,
  selector: string,
  agent: string
) {
  const { worker, dispatch, projection } = value
  const id = attempt.dispatchId
  requireProof(
    !!id &&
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
}

function matchesStructuredWorker({ worker, dispatch }: Observation, runtimeId?: string) {
  return (
    !!runtimeId &&
    worker.runtimeEpoch === runtimeId &&
    worker.startOptions.mode?.mode === 'structured' &&
    worker.startOptions.agent === 'codex' &&
    typeof dispatch.assigneeHandle === 'string' &&
    !!dispatch.assigneeHandle &&
    worker.agentTerminalHandle === dispatch.assigneeHandle
  )
}

export function workerWait(
  ...args: [...Parameters<typeof checkIdentity>, runtimeId: string | undefined]
) {
  const [value, attempt, run, workspace, selector, agent, runtimeId] = args
  checkIdentity(value, attempt, run, workspace, selector, agent)
  const { observation, worker, dispatch, projection } = value
  if (
    worker.state !== 'ready' ||
    dispatch.status !== 'dispatched' ||
    projection.outcome !== 'in_progress' ||
    !observation?.exactWorker ||
    observation.status !== 'live' ||
    projection.liveness?.verdict !== 'live' ||
    !matchesStructuredWorker(value, runtimeId) ||
    !projection.attention?.requiresAction
  ) {
    return
  }
  const categories = projection.attention.categories
  if (
    Array.isArray(categories) &&
    categories.length &&
    categories.every((c) => c === 'approval' || c === 'input' || c === 'guidance')
  ) {
    return categories.includes('approval')
      ? 'approval'
      : categories.includes('input')
        ? 'input'
        : 'guidance'
  }
  return undefined
}

export function checkObservation(
  ...args: [...Parameters<typeof checkIdentity>, runtimeId?: string]
) {
  const [value, attempt, run, workspace, selector, agent, runtimeId] = args
  checkIdentity(value, attempt, run, workspace, selector, agent)
  const { worker, dispatch, projection, observation } = value
  const categories = projection.attention?.categories
  requireProof(Array.isArray(categories), 'missing_observation')
  requireProof(
    !observation?.agentWait &&
      !categories.some((c) => ['approval', 'input', 'guidance'].includes(c)),
    'human_input'
  )
  if (worker.state === 'succeeded') {
    const structured = worker.startOptions.mode?.mode === 'structured' && agent === 'codex'
    const proof = worker.completionEvidence
    requireProof(
      structured ||
        agent !== 'codex' ||
        (!proof && !dispatch.assigneeHandle?.startsWith('structworker_')),
      'worker_identity'
    )
    if (structured) {
      requireProof(
        matchesStructuredWorker(value, runtimeId) &&
          observation?.exactWorker === true &&
          (observation.status === 'live' || observation.status === 'exited') &&
          proof?.source === 'worker_report' &&
          proof.runId === run &&
          proof.taskId === attempt.taskId &&
          proof.dispatchId === attempt.dispatchId &&
          /^msg_[a-zA-Z0-9_-]{1,120}$/.test(proof.messageId),
        'inconsistent_completion'
      )
    }
    // A settled report outlives the fleet heartbeat. Never infer that the process is live.
    const missing = projection.liveness?.reason === 'missing_status'
    const heartbeat = missing ? 'unverifiable' : 'stale'
    const heartbeatOnly =
      structured &&
      projection.liveness?.verdict === 'unverifiable' &&
      (missing || projection.liveness.reason === 'stale_status') &&
      projection.attention.requiresAction === missing &&
      categories.includes(heartbeat) &&
      categories.every((c) => c === heartbeat || c === 'root_completion')
    requireProof(
      worker.stage === 'settled' &&
        dispatch.status === 'completed' &&
        projection.outcome === 'succeeded' &&
        (heartbeatOnly ||
          ((!structured ||
            projection.liveness?.verdict === 'live' ||
            projection.liveness?.verdict === 'exited') &&
            projection.attention.requiresAction === false &&
            categories.every((c) => c === 'root_completion'))),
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

  check(...args: Parameters<typeof checkIdentity>) {
    const [value, attempt] = args
    if (this.attempt !== attempt) {
      return checkObservation(...args, this.runtimeId)
    }

    const { worker, dispatch, projection } = value
    const handle = dispatch?.assigneeHandle
    const structured = !!worker && !!dispatch && matchesStructuredWorker(value, this.runtimeId)
    if (this.waiting) {
      requireProof(structured && this.handle === handle, 'worker_identity')
      if (performance.now() >= this.until) {
        throw new UnverifiableWorker('missing_status')
      }
    }
    try {
      const settled = checkObservation(...args, this.runtimeId)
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
