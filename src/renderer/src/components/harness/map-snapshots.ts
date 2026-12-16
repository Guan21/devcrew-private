import { create } from 'zustand'
import type { ExecutionReport } from '../../../../shared/harness/report'

type Step = ExecutionReport['tasks'][number]
type ObservedStep = Pick<Step, 'id' | 'taskId' | 'dispatchId' | 'agent' | 'state'> & {
  at: string
  verdict?: 'pass' | 'repair'
  messageId?: string
}
export type HarnessMapSnapshot = ExecutionReport & { observations: ObservedStep[] }
export const useHarnessSnapshots = create<HarnessMapSnapshot[]>(() => [])

// Polls record observations only. Never infer an unobserved start, test or acceptance.
function collect(report: ExecutionReport, prior?: HarnessMapSnapshot): HarnessMapSnapshot {
  const previous =
    prior &&
    prior.run === report.run &&
    prior.digest === report.digest &&
    prior.maxParallel === report.maxParallel &&
    prior.executionDigest === report.executionDigest
      ? prior
      : undefined
  const observations = previous?.observations.slice() ?? []
  for (const task of report.tasks) {
    const { id, taskId, dispatchId, agent, state, review } = task
    const last = previous?.tasks.find((t) => t.taskId === taskId)
    if (
      last &&
      last.id === id &&
      last.dispatchId === dispatchId &&
      last.agent === agent &&
      last.state === state &&
      last.review?.messageId === review?.messageId &&
      last.review?.verdict === review?.verdict
    ) {
      continue
    }
    observations.push({
      id,
      taskId,
      dispatchId,
      agent,
      state,
      at: report.generatedAt,
      verdict: review?.verdict,
      messageId: review?.messageId
    })
  }
  return { ...report, observations: observations.slice(-48) }
}

export function rememberHarnessSnapshot(report: ExecutionReport) {
  if (report.source !== 'desktop_snapshot') {
    return
  }
  useHarnessSnapshots.setState(
    (previous) => [
      collect(
        report,
        previous.find((row) => row.worktree === report.worktree)
      ),
      ...previous.filter((row) => row.worktree !== report.worktree).slice(0, 11)
    ],
    true
  )
}
