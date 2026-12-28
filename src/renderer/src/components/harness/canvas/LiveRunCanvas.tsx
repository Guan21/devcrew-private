import { useEffect, useState } from 'react'
import type { HarnessView } from '../../../../../shared/harness/control'
import { repairSteps } from '../../../../../shared/harness/preview'
import { reportFromView } from '../../../../../shared/harness/report'
import { desktopPlan, type DesktopPlan } from '../desktop-plan'
import { taskLabels } from '../execution-labels'
import HarnessCanvas from './HarnessCanvas'

function projectRun(plan: DesktopPlan, view: HarnessView) {
  try {
    const report = reportFromView(plan, view)
    const { manifest, order } = plan
    const tasks = order.map((id) => manifest.tasks.find((task) => task.id === id)!)
    for (let round = 1; round <= report.repairRounds; round++) {
      tasks.push(...repairSteps(manifest, round, tasks.at(-1)!.id))
    }
    const labels = taskLabels()
    const states = new Map(
      report.tasks.map((task) => [task.id, labels[task.review?.verdict ?? task.state]])
    )
    return { manifest: { ...manifest, tasks }, states, tasks: report.tasks }
  } catch {
    return null
  }
}

export function LiveRunCanvas({ plan, view }: { plan: DesktopPlan; view: HarnessView }) {
  const [selected, setSelected] = useState('')
  const [verified, setVerified] = useState<DesktopPlan>()
  const { content } = plan
  useEffect(() => {
    let closed = false
    void desktopPlan(content).then(
      (checked) => {
        if (!closed) {
          setVerified(checked)
        }
      },
      () => {
        if (!closed) {
          setVerified(undefined)
        }
      }
    )
    return () => {
      closed = true
    }
  }, [content])
  if (
    !verified ||
    verified.content !== content ||
    verified.digest !== plan.digest ||
    verified.content !== JSON.stringify(plan.manifest) ||
    view.phase === 'unverifiable' ||
    view.gap
  ) {
    return null
  }
  const run = projectRun(verified, view)
  if (!run) {
    return null
  }
  const current =
    run.tasks.find((task) => task.id === selected) ??
    run.tasks.find((task) => task.state === 'running') ??
    run.tasks[0]
  return (
    <div className="space-y-2">
      <HarnessCanvas
        manifest={run.manifest}
        selectedId={current.id}
        onSelect={setSelected}
        readOnly
        onChange={() => undefined}
        layoutKey={view.executionDigest}
        runStates={run.states}
      />
      <code className="block select-text break-all text-xs text-muted-foreground">
        {view.target.run} · {current.taskId}
        {current.dispatchId && ` · ${current.dispatchId}`}
      </code>
    </div>
  )
}
