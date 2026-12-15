export type Attempt = {
  id: string
  taskId: string
  dispatchId?: string
  state: 'queued' | 'starting' | 'running' | 'succeeded'
}
export type Observation = {
  dispatch: { id: string; runId: string; taskId: string; status: string; assigneeHandle?: string }
  worker: {
    dispatchId: string
    state: string
    stage: string
    worktreeId: string
    startOptions: { agent: string; worktree: string }
  }
  observation?: { agentWait?: unknown; status: string; exactWorker: boolean }
  projection: {
    outcome: string
    host: { kind: string }
    workspace: { id: string }
    dispatchId: string
    runId: string
    taskId: string
    liveness: { verdict: string }
    attention: { requiresAction: boolean; categories: string[] }
  }
}

export class Pause extends Error {}
export function requireProof(value: unknown, reason: string): asserts value {
  if (!value) {
    throw new Pause(reason)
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
  requireProof(
    observation?.exactWorker === true &&
      observation.status === 'live' &&
      projection.outcome === 'in_progress' &&
      categories.length === 0 &&
      projection.liveness?.verdict === 'live' &&
      projection.attention.requiresAction === false,
    'worker_unverifiable'
  )
  return false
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
