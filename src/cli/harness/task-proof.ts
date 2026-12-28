import type { HarnessManifest } from '../../shared/harness/manifest'
import type { TaskRow } from './coordinator-binding'
import { requireProof, type Attempt } from './worker-proof'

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
  if (row.status === 'completed') {
    requireProof(
      row.dispatch_id == null || row.dispatch_id === attempt.dispatchId,
      'task_dispatch_changed'
    )
  }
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
