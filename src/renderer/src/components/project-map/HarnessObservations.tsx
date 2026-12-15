import { useHarnessSnapshots } from '../harness/map-snapshots'
import { phaseLabels, taskLabels } from '../harness/execution-labels'
import { Button } from '../ui/button'
import { Progress } from '../ui/progress'
import { useLanText } from './LanTeamControls'

type Props = {
  view: 'activity' | 'progress' | 'tasks'
  target: string
  onEvidence?: () => void
}

export function HarnessObservations({ view, target, onEvidence }: Props) {
  const report = useHarnessSnapshots((rows) => rows.find((row) => row.worktree === target))
  const text = useLanText()
  if (!report) {
    return null
  }
  const states = taskLabels()
  const total = report.tasks.length
  return (
    <section
      data-harness-map={view}
      className="mx-5 my-3 space-y-2 rounded-lg border p-3 text-xs [overflow-wrap:anywhere]"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{text('Harness snapshot', 'Harness 快照')}</h3>
        <code className="select-text">{report.run}</code>
        <time className="text-muted-foreground" dateTime={report.generatedAt}>
          {new Date(report.generatedAt).toLocaleString()}
        </time>
        <span>{phaseLabels()[report.phase]}</span>
      </div>
      {view === 'progress' ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="tabular-nums">
            {report.completed} / {total}
          </span>
          <Progress
            className="min-w-24 flex-1"
            aria-label={text('Workers finished', '已完成的执行任务')}
            value={(100 * report.completed) / total}
          />
          <span>
            {text('Repair rounds', '修复轮数')} · {report.repairRounds}
          </span>
        </div>
      ) : (
        <ol className="divide-y">
          {report.tasks.map((task) => (
            <li className="flex flex-wrap gap-2 py-1.5" key={task.taskId}>
              <code>{task.id}</code>
              <span>
                {task.agent} · {task.role}
              </span>
              <strong>{states[task.review?.verdict ?? task.state]}</strong>
              {view === 'tasks' && (
                <code className="select-text text-muted-foreground">
                  {[task.taskId, task.dispatchId, task.review?.messageId]
                    .filter(Boolean)
                    .join(' · ')}
                </code>
              )}
            </li>
          ))}
        </ol>
      )}
      {view === 'tasks' && <code className="block select-text">{report.executionDigest}</code>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground">
          {text(
            'Last observed in this window. Tests and acceptance have not been evaluated.',
            '仅显示此窗口最近观察到的状态。测试和验收结果尚未评定。'
          )}
        </p>
        {onEvidence && (
          <Button variant="outline" size="sm" onClick={onEvidence}>
            {text('View Harness evidence', '查看 Harness 证据')}
          </Button>
        )}
      </div>
    </section>
  )
}
