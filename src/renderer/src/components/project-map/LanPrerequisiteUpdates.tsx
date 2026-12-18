import { useState } from 'react'
import type { LanState, LanTaskEvent } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { useLanText } from './LanTeamControls'
import { taskUpdates, useTaskActionLabels } from './LanTaskHistory'

function Notice({ taskId, event }: { taskId: string; event: LanTaskEvent }) {
  const text = useLanText()
  const actions = useTaskActionLabels()
  const [seen, mark] = useState(false)
  return (
    <li className="flex flex-wrap items-center gap-2 break-all py-2 text-xs">
      <span>
        <bdi className="font-medium">{taskId}</bdi> {text('depends on', '依赖')}{' '}
        <bdi className="font-medium">{event.taskId}</bdi>
      </span>
      <strong>{actions[event.action]}</strong>
      <time dateTime={event.occurredAt} className="mr-auto text-muted-foreground">
        {new Date(event.occurredAt).toLocaleString()}
      </time>
      {seen ? (
        <span className="text-muted-foreground">{text('Seen here', '本机已读')}</span>
      ) : (
        <Button type="button" size="xs" variant="outline" onClick={() => mark(true)}>
          {text('Mark seen', '标为已读')}
        </Button>
      )}
      <details className="basis-full">
        <summary className="cursor-pointer text-muted-foreground">
          {text('Update details', '更新详情')}
        </summary>
        <p>
          {text('Reporting device', '上报设备')} ·{' '}
          <code className="select-text">{event.deviceId}</code>
        </p>
        <p>
          {text('Event', '事件')} · <code className="select-text">{event.eventId}</code>
        </p>
      </details>
    </li>
  )
}

export function LanPrerequisiteUpdates({ state }: { state: LanState }) {
  const text = useLanText()
  const { collaboration: live, deviceId, snapshot, recentEvents } = state
  if (
    !live?.ownership ||
    !live.dependencies ||
    !deviceId ||
    !snapshot ||
    state.error ||
    state.role === 'reviewer' ||
    !['hosting', 'connected'].includes(state.mode)
  ) {
    return null
  }
  const tasks = new Map(
    snapshot.tasks.filter((t) => t.projectId === snapshot.projectId).map((t) => [t.taskId, t])
  )
  const mine = new Map(
    live.ownership.assignments
      .filter((a) => a.deviceId === deviceId && tasks.has(a.taskId))
      .map((a) => [a.taskId, a.revision])
  )
  const rows = live.dependencies.links.flatMap(({ taskId, dependsOn }) => {
    const task = tasks.get(dependsOn)
    if (!task || !mine.has(taskId)) {
      return []
    }
    const event = taskUpdates(task, recentEvents)[0]
    if (!event) {
      return []
    }
    const key = JSON.stringify([
      state.teamId,
      snapshot.projectId,
      live.sessionId,
      deviceId,
      taskId,
      mine.get(taskId),
      dependsOn,
      event.eventId
    ])
    return [<Notice key={key} taskId={taskId} event={event} />]
  })
  if (!rows.length) {
    return null
  }
  const label = text('Prerequisite updates for my tasks', '我的任务 · 前置任务动态')
  return (
    <section aria-label={label} className="min-w-0 space-y-1 border-b px-5 py-3 text-sm">
      <h3 className="font-medium">{label}</h3>
      <p className="text-xs text-muted-foreground">
        {text(
          'Latest team report per prerequisite. Seen marks last only in this view.',
          '每个前置任务显示最近一次团队上报。已读标记仅在当前视图保留。'
        )}
      </p>
      <ul aria-live="polite" className="max-h-60 divide-y overflow-y-auto scrollbar-sleek">
        {rows}
      </ul>
    </section>
  )
}
