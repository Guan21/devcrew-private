import { useState } from 'react'
import {
  MAX_LAN_RECENT_EVENTS,
  type LanTaskEvent,
  type LanState
} from '../../../../shared/lan-team'
import type { ProjectTaskState } from '../../../../shared/project-state/project-state'
import { Button } from '../ui/button'
import { useLanText } from './LanTeamControls'

export function taskUpdates(task: ProjectTaskState, events: readonly LanTaskEvent[] | undefined) {
  if (!events?.length) {
    return []
  }
  const refs = new Set(task.evidenceRefs)
  return events
    .filter(
      (row) =>
        row.projectId === task.projectId && row.taskId === task.taskId && refs.has(row.eventId)
    )
    .toReversed()
}

export function useTaskActionLabels() {
  const text = useLanText()
  return {
    'task.started': text('Task started', '任务已开始'),
    'task.completed': text('Task completed', '任务已完成'),
    'review.requested': text('Review requested', '已发起复核'),
    'review.completed': text('Review completed', '复核已完成')
  }
}

export function LanTaskHistory({ events }: { events: readonly LanTaskEvent[] }) {
  const text = useLanText()
  const actions = useTaskActionLabels()
  const label = text('Recent team activity', '团队近期活动')
  return (
    <section aria-label={label} className="space-y-2">
      <h3 className="font-medium">{label}</h3>
      <p className="text-xs text-muted-foreground">
        {text(
          `Updates for this task from the latest ${MAX_LAN_RECENT_EVENTS} team events. Newest first.`,
          `显示团队最近 ${MAX_LAN_RECENT_EVENTS} 条事件中与此任务有关的更新，最新的排在前面。`
        )}
      </p>
      <ol className="divide-y divide-border rounded-md border border-border">
        {events.map((row) => (
          <li key={row.eventId} className="space-y-1 break-all px-3 py-2 text-xs">
            <div className="flex flex-wrap justify-between gap-1">
              <span className="font-medium">{actions[row.action]}</span>
              <time className="text-muted-foreground" dateTime={row.occurredAt}>
                {row.occurredAt}
              </time>
            </div>
            <p>
              {text('Reporting device', '上报设备')} ·{' '}
              <code className="select-text">{row.deviceId}</code>
            </p>
            {row.reviewId && (
              <p>
                {text('Review', '复核')} · <code className="select-text">{row.reviewId}</code>
              </p>
            )}
            <p className="text-muted-foreground">
              {text('Event', '事件')} · <code className="select-text">{row.eventId}</code>
            </p>
          </li>
        ))}
      </ol>
    </section>
  )
}

export function ReviewEvidence({ state, taskId }: { state: LanState; taskId: string }) {
  const text = useLanText()
  const [open, setOpen] = useState(false)
  const task = state.snapshot?.tasks.find(
    (t) => t.taskId === taskId && t.projectId === state.snapshot?.projectId
  )
  if (!task) {
    return null
  }
  const events = open ? taskUpdates(task, state.recentEvents) : []
  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        aria-expanded={open}
        aria-label={text('View evidence for ', '查看任务证据 ') + taskId}
        onClick={() => setOpen(!open)}
      >
        {open ? text('Hide evidence', '收起证据') : text('View evidence', '查看证据')}
      </Button>
      {open && (
        <section
          className="order-last min-w-0 basis-full"
          aria-label={text('Evidence for ', '任务证据 ') + taskId}
        >
          {events.length ? (
            <LanTaskHistory events={events} />
          ) : (
            <p className="text-xs text-muted-foreground">
              {text(
                'No recent updates for this task. See Task evidence for the full list of IDs.',
                '近期没有此任务的更新。完整编号见任务证据。'
              )}
            </p>
          )}
        </section>
      )}
    </>
  )
}
