import { create } from 'zustand'
import type { ExecutionReport } from '../../../../shared/harness/report'

// Keep only the last observed report per checkout in this renderer.
export const useHarnessSnapshots = create<ExecutionReport[]>(() => [])

export function rememberHarnessSnapshot(report: ExecutionReport) {
  if (report.source !== 'desktop_snapshot') {
    return
  }
  useHarnessSnapshots.setState(
    (previous) => [
      report,
      ...previous.filter((row) => row.worktree !== report.worktree).slice(0, 11)
    ],
    true
  )
}
