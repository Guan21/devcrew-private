import { useEffect, useState } from 'react'
import type { HarnessView } from '../../../../shared/harness/control'
import type { HarnessMapSnapshot } from '../harness/map-snapshots'

type Step = HarnessMapSnapshot['tasks'][number]
type Live = { key: string; sessionId: string; phase: Step['state'] }

export function stepKey(report: HarnessMapSnapshot, step: Step) {
  return JSON.stringify([
    report.worktree,
    report.run,
    report.digest,
    report.executionDigest,
    report.maxParallel,
    step.taskId,
    step.id,
    step.agent,
    step.dispatchId
  ])
}

// A cached snapshot identifies the chosen step. Only a matching live session can refresh it.
export function useLanHarnessStep(report: HarnessMapSnapshot | undefined, step: Step | undefined) {
  const [live, setLive] = useState<Live | null>()
  const key = report && step ? stepKey(report, step) : undefined
  const { worktree, digest, run, maxParallel, executionDigest } = report ?? {}
  const { id, taskId, dispatchId } = step ?? {}
  useEffect(() => {
    const api = window.api?.harnessControl
    if (!api || !key || !worktree || !run || !digest || !maxParallel || !dispatchId) {
      setLive(undefined)
      return
    }
    const target = { worktree, run, digest, maxParallel }
    let retired = false
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      timer = setTimeout(() => {
        retired = true
        setLive(null)
      }, 5000)
      let current: HarnessView | null = null
      try {
        current = await api!.request({ type: 'status', target })
      } catch {
        // Lost contact must not renew the previous observation.
      }
      if (retired) {
        return
      }
      clearTimeout(timer)
      const match = current?.tasks.find(
        (row) => row.id === id && row.taskId === taskId && row.dispatchId === dispatchId
      )
      if (
        !current ||
        !match ||
        current.executionDigest !== executionDigest ||
        current.target.worktree !== worktree ||
        current.target.run !== run ||
        current.target.digest !== digest ||
        current.target.maxParallel !== maxParallel
      ) {
        setLive(null)
        return
      }
      setLive({
        key: key!,
        sessionId: current.sessionId,
        phase: current.phase === 'unverifiable' ? 'unverifiable' : match.state
      })
      timer = setTimeout(() => void poll(), 1500)
    }
    void poll()
    return () => {
      retired = true
      clearTimeout(timer)
    }
  }, [key, worktree, run, digest, maxParallel, executionDigest, id, taskId, dispatchId])
  return live && live.key !== key ? undefined : live
}
