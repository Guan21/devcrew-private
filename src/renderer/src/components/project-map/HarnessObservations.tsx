import type { HarnessMapSnapshot } from '../harness/map-snapshots'
import { phaseLabels, taskLabels } from '../harness/execution-labels'
import { Button } from '../ui/button'
import { Progress } from '../ui/progress'
import { useLanText } from './LanTeamControls'

type Props = {
  view: 'activity' | 'progress' | 'tasks'
  report: HarnessMapSnapshot
  onEvidence?: () => void
}

export function HarnessObservations({ view, report, onEvidence }: Props) {
  const text = useLanText()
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
      {view === 'activity' && report.observations.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">
            {text('Observed task changes', '观察到的任务变化')}
          </summary>
          <p className="my-2 text-muted-foreground">
            {text(
              'Last 48 changes in this window, newest first. Times show when the desktop observed each state.',
              '当前窗口最近 48 条变化，按观察时间倒序显示。'
            )}
          </p>
          <ol className="divide-y">
            {report.observations.toReversed().map((entry, i) => (
              <li key={i} className="flex flex-wrap items-center gap-2 py-1.5">
                <time dateTime={entry.at} className="text-muted-foreground">
                  {new Date(entry.at).toLocaleString()}
                </time>
                <span>
                  {entry.agent} · {entry.id} · {states[entry.verdict ?? entry.state]}
                </span>
                <code className="select-text text-muted-foreground">
                  {[entry.taskId, entry.dispatchId, entry.messageId].filter(Boolean).join(' · ')}
                </code>
              </li>
            ))}
          </ol>
        </details>
      )}
      {view === 'tasks' && report.agentEvents.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">
            {text('Agent events', 'Agent 事件')} · {report.agentEvents.length}
          </summary>
          <p className="my-2 text-muted-foreground">
            {text(
              'First observed activity, completion and recorded reviews. Times are local observations. Up to 48 events in this window.',
              '显示首次观察到的运行、完成和复核结果。时间为本地观察时间，当前窗口最多保留 48 条。'
            )}
          </p>
          <ol className="divide-y">
            {report.agentEvents.toReversed().map((event) => (
              <li key={event.eventId} className="flex flex-wrap items-center gap-2 py-1.5">
                <time dateTime={event.occurredAt} className="text-muted-foreground">
                  {new Date(event.occurredAt).toLocaleString()}
                </time>
                <span>{event.actor.provider}</span>
                <code>{event.eventType}</code>
                {event.eventType === 'review.completed' && (
                  <>
                    {event.payload.metadata?.verdict === 'repair' && (
                      <strong>{states.repair}</strong>
                    )}
                    {event.payload.metadata?.verdict === 'pass' && <strong>{states.pass}</strong>}
                    <code className="select-text">{event.payload.reviewId}</code>
                  </>
                )}
                <code className="select-text text-muted-foreground">
                  {event.taskId} · {event.sessionId}
                </code>
              </li>
            ))}
          </ol>
        </details>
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
