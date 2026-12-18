import { useState } from 'react'
import {
  lanDependencyState,
  MAX_LAN_DEPENDENCIES,
  MAX_LAN_DEPENDENCY_HISTORY,
  type LanDependencyState,
  type LanDependencyHistory
} from '../../../../shared/lan-collaboration'
import type { LanState, LanCommand } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { AccessTime } from './LanAccessHistory'
import { Choice, useLanText } from './LanTeamControls'

type Props = { state: LanState; busy: boolean; send: (command: LanCommand) => Promise<void> }
type Edge = LanDependencyState['links'][number]

function LinkForm({
  tasks,
  dependencies,
  link,
  busy
}: {
  tasks: string[]
  dependencies: LanDependencyState
  link: (edge: Edge) => void
  busy: boolean
}) {
  const text = useLanText()
  const [open, toggle] = useState(false)
  const [taskId, select] = useState('')
  const [dependsOn, setPrerequisite] = useState('')
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => toggle(true)}
      >
        {text('New dependency', '新建依赖')}
      </Button>
    )
  }
  const selected = tasks.includes(taskId) && tasks.includes(dependsOn)
  const valid =
    selected &&
    lanDependencyState.safeParse({
      revision: dependencies.revision + 1,
      links: [...dependencies.links, { taskId, dependsOn }]
    }).success
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-2" disabled={busy}>
      <Choice
        title={text('Dependent task', '依赖方任务')}
        options={Object.fromEntries(tasks.map((id) => [id, id]))}
        value={tasks.includes(taskId) ? taskId : ''}
        change={(id) => {
          select(id)
          setPrerequisite('')
        }}
      />
      <span className="text-xs text-muted-foreground">{text('depends on', '依赖')}</span>
      <Choice
        title={text('Prerequisite task', '前置任务')}
        options={Object.fromEntries(tasks.filter((id) => id !== taskId).map((id) => [id, id]))}
        value={tasks.includes(dependsOn) ? dependsOn : ''}
        change={setPrerequisite}
      />
      <Button
        type="button"
        size="sm"
        disabled={!valid || busy}
        onClick={() => link({ taskId, dependsOn })}
      >
        {text('Link tasks', '建立依赖')}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        onClick={() => {
          toggle(false)
          select('')
          setPrerequisite('')
        }}
      >
        {text('Cancel', '取消')}
      </Button>
      {selected && !valid && (
        <p role="status" className="text-xs text-muted-foreground">
          {text(
            'Choose a different pair. This link would duplicate a dependency or create a cycle.',
            '请选择其他任务。此操作会产生重复依赖或循环依赖。'
          )}
        </p>
      )}
    </fieldset>
  )
}

function History({ history }: { history: LanDependencyHistory }) {
  const text = useLanText()
  return (
    <details className="space-y-1 text-xs">
      <summary className="cursor-pointer">{text('Dependency history', '依赖变更记录')}</summary>
      {history.hasMore && (
        <p className="text-muted-foreground">
          {text(
            `Showing the latest ${MAX_LAN_DEPENDENCY_HISTORY} changes.`,
            `仅显示最近 ${MAX_LAN_DEPENDENCY_HISTORY} 条变更。`
          )}
        </p>
      )}
      <ol className="max-h-52 divide-y divide-border overflow-y-auto scrollbar-sleek">
        {history.entries.slice(0, MAX_LAN_DEPENDENCY_HISTORY).map((row) => (
          <li key={row.revision} className="space-y-1 break-all py-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <strong>
                {row.action === 'link'
                  ? text('Dependency added', '已建立依赖')
                  : text('Dependency removed', '已解除依赖')}
              </strong>
              <span>v{row.revision}</span>
              <AccessTime
                value={row.recordedAt}
                fallback={text('Time unavailable', '时间暂无记录')}
              />
            </div>
            <p>
              {text('Task', '任务')} · <bdi>{row.taskId}</bdi> · {text('Prerequisite', '前置任务')}{' '}
              · <bdi>{row.dependsOn}</bdi>
            </p>
            <p className="text-muted-foreground">
              {text('Host device', '主机设备')} ·{' '}
              <code className="select-text">{row.operatorId}</code>
            </p>
          </li>
        ))}
      </ol>
    </details>
  )
}

export function LanDependencies({ state, busy, send }: Props) {
  const text = useLanText()
  const { teamId, collaboration, snapshot, dependencyHistory, role, mode } = state
  const dependencies = collaboration?.dependencies
  if (
    !teamId ||
    !snapshot ||
    !collaboration ||
    !dependencies ||
    !role ||
    state.error ||
    (mode !== 'hosting' && mode !== 'connected')
  ) {
    return null
  }
  const { sessionId } = collaboration
  const { projectId } = snapshot
  const host = mode === 'hosting' && role === 'host'
  const history =
    host && dependencyHistory?.projectId === projectId && dependencyHistory.entries.length
      ? dependencyHistory
      : undefined
  const tasks = new Map(
    snapshot.tasks.filter((t) => t.projectId === projectId).map((t) => [t.taskId, t.lifecycle])
  )
  const { revision, links } = dependencies
  const visible = links.filter((l) => tasks.has(l.taskId) && tasks.has(l.dependsOn))
  const canAdd = host && tasks.size >= 2 && links.length < MAX_LAN_DEPENDENCIES
  if (!visible.length && !canAdd && !history) {
    return null
  }
  const title = text('Task dependencies', '任务依赖')
  const statuses = {
    started: text('Prerequisite pending', '前置任务未完成'),
    completed: text('Prerequisite completed', '前置任务已完成'),
    unknown: text('Prerequisite status unknown', '前置任务状态未知')
  }
  function change(action: 'link' | 'unlink', edge: Edge) {
    if (host && !busy && teamId) {
      void send({ type: 'setDependency', teamId, sessionId, revision, action, ...edge })
    }
  }
  return (
    <section aria-label={title} className="min-w-0 space-y-2 border-b px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        {canAdd && (
          <LinkForm
            key={JSON.stringify([teamId, projectId, sessionId, revision])}
            tasks={[...tasks.keys()]}
            dependencies={dependencies}
            busy={busy}
            link={(edge) => change('link', edge)}
          />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {text(
          'The host records dependencies. Reported progress never blocks work or changes another task’s status.',
          '由主机记录依赖。团队上报的进度不会阻止工作或更改其他任务的状态。'
        )}
      </p>
      {host && links.length >= MAX_LAN_DEPENDENCIES && (
        <p role="status" className="text-xs text-muted-foreground">
          {text(
            `All ${MAX_LAN_DEPENDENCIES} links are in use. Remove one to add another.`,
            `已达到 ${MAX_LAN_DEPENDENCIES} 条依赖上限。请先解除一条依赖。`
          )}
        </p>
      )}
      {visible.length > 0 && (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto scrollbar-sleek">
          {visible.map((edge) => (
            <li
              key={JSON.stringify([edge.taskId, edge.dependsOn])}
              className="flex flex-wrap items-center gap-2 py-2 text-xs"
            >
              <p className="min-w-0 break-all">
                <bdi className="font-medium">{edge.taskId}</bdi> {text('depends on', '依赖')}{' '}
                <bdi className="font-medium">{edge.dependsOn}</bdi>
              </p>
              <span className="mr-auto text-muted-foreground">
                {statuses[tasks.get(edge.dependsOn) ?? 'unknown']}
              </span>
              {host && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => change('unlink', edge)}
                >
                  {text('Remove dependency', '解除依赖')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {history && <History history={history} />}
    </section>
  )
}
