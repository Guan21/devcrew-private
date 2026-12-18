import { ChevronRight, Circle, CircleCheck, CircleDot } from 'lucide-react'
import type {
  ProjectStateSnapshot,
  ProjectTaskState
} from '../../../../shared/project-state/project-state'
import { Button } from '../ui/button'
import { Progress } from '../ui/progress'
import { useLanText } from './LanTeamControls'
import { lifecycleLabel } from './ProjectMapTaskDetail'

type Props = {
  view: 'activity' | 'progress'
  snapshot: ProjectStateSnapshot | undefined
  selectedFile?: string
  onOpenFile?: (path: string) => void
  onSelectTask: (taskId: string) => void
}

const lifecycleIcons = { started: CircleDot, completed: CircleCheck, unknown: Circle }

export function ObservationMaps({ view, snapshot, selectedFile, onOpenFile, onSelectTask }: Props) {
  const text = useLanText()
  const valid = snapshot && snapshot.tasks.every((task) => task.projectId === snapshot.projectId)
  const tasks = valid
    ? snapshot.tasks.filter(
        (task) => selectedFile === undefined || task.changedFiles.includes(selectedFile)
      )
    : []
  const latest = (task: ProjectTaskState) => {
    const time = Date.parse(task.lastObservedAt)
    return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY
  }
  tasks.sort((a, b) => latest(b) - latest(a))

  return (
    <section className="space-y-4 px-5 py-4 text-sm">
      {selectedFile !== undefined && (
        <p className="break-all font-mono text-xs text-muted-foreground">{selectedFile}</p>
      )}
      {!valid ? (
        <p role="status">
          {text('No authorized project observations available.', '暂无已授权的项目记录。')}
        </p>
      ) : tasks.length === 0 ? (
        <p role="status">
          {selectedFile === undefined
            ? text('No tasks recorded for this project.', '该项目暂无任务记录。')
            : text('No recorded tasks changed this file.', '暂无涉及此文件的任务记录。')}
        </p>
      ) : view === 'activity' ? (
        <>
          <h2 className="font-medium">{text('Latest observation per task', '各任务的最近记录')}</h2>
          <p className="text-xs text-muted-foreground">
            {text(
              'Recorded activity does not establish current presence.',
              '活动记录无法证明当前在线状态。'
            )}
          </p>
          <ol className="ml-2 border-l border-border">
            {tasks.map((task) => {
              const Icon = lifecycleIcons[task.lifecycle]
              return (
                <li key={task.taskNodeId} className="relative space-y-1 pb-5 pl-5">
                  <Icon
                    aria-hidden="true"
                    className="absolute top-1 -left-2 size-4 bg-background"
                  />
                  <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
                    <span>{lifecycleLabel(task.lifecycle)}</span>
                    {task.lastObservedAt ? (
                      <time dateTime={task.lastObservedAt}>{task.lastObservedAt}</time>
                    ) : (
                      text('Time unavailable', '暂无时间记录')
                    )}
                  </div>
                  <TaskSummary task={task} onSelectTask={onSelectTask} />
                  {task.runs.map((run) => (
                    <p key={run.runId} className="break-all text-xs">
                      {text('Run', '运行')} <code>{run.runId}</code> ·{' '}
                      {run.status === 'failed'
                        ? text('Failed', '失败')
                        : lifecycleLabel(run.status)}
                      {run.agentNodeIds.length > 0 && (
                        <>
                          {' '}
                          · {text('Agents', '执行者')} <code>{run.agentNodeIds.join(', ')}</code>
                        </>
                      )}
                    </p>
                  ))}
                  {task.changedFiles.length > 0 && (
                    <ul className="flex flex-wrap gap-x-3 break-all font-mono text-xs">
                      {task.changedFiles.map((file) => (
                        <li key={file} className="min-w-0">
                          {onOpenFile ? (
                            <Button
                              type="button"
                              variant="link"
                              size="xs"
                              className="h-auto px-0 text-left whitespace-normal"
                              onClick={() => onOpenFile(file)}
                            >
                              {file}
                            </Button>
                          ) : (
                            file
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              )
            })}
          </ol>
        </>
      ) : (
        <TaskProgress tasks={tasks} onSelectTask={onSelectTask} />
      )}
    </section>
  )
}

function TaskProgress({
  tasks,
  onSelectTask
}: {
  tasks: ProjectTaskState[]
  onSelectTask: Props['onSelectTask']
}) {
  const text = useLanText()
  const completed = tasks.filter((task) => task.lifecycle === 'completed').length
  const label = text('Recorded tasks completed', '已记录任务的完成情况')
  return (
    <>
      <div className="space-y-2">
        <h2 className="flex items-center justify-between gap-3 font-medium">
          {label}
          <span className="tabular-nums">
            {completed} / {tasks.length}
          </span>
        </h2>
        <Progress aria-label={label} value={(completed / tasks.length) * 100} />
      </div>
      <div className="grid gap-3 lg:grid-cols-3">
        {(['started', 'completed', 'unknown'] as const).map((status) => {
          const group = tasks.filter((task) => task.lifecycle === status)
          const Icon = lifecycleIcons[status]
          return (
            <section key={status} className="min-w-0 rounded-lg border border-border">
              <h3 className="flex items-center gap-2 bg-muted/50 p-3 text-xs font-semibold">
                <Icon className="size-4" aria-hidden="true" />
                {lifecycleLabel(status)}
                <span className="ml-auto tabular-nums">{group.length}</span>
              </h3>
              <ul className="divide-y divide-border">
                {group.map((task) => (
                  <li className="p-3" key={task.taskNodeId}>
                    <TaskSummary task={task} onSelectTask={onSelectTask} />
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </>
  )
}

function TaskSummary({
  task,
  onSelectTask
}: {
  task: ProjectTaskState
  onSelectTask: Props['onSelectTask']
}) {
  const text = useLanText()
  const { testResults, reviews } = task
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto max-w-full px-0 text-left whitespace-normal"
        onClick={() => onSelectTask(task.taskId)}
      >
        <span className="min-w-0 break-all">{task.taskId}</span>
        <ChevronRight aria-hidden="true" />
      </Button>
      {task.observedSignals.failedRun && <p>{text('Failed run recorded', '有运行失败记录')}</p>}
      {testResults.passed + testResults.failed + testResults.skipped > 0 && (
        <p>
          {text('Tests', '测试')} · {testResults.passed} {text('passed', '通过')} ·{' '}
          {testResults.failed} {text('failed', '失败')} · {testResults.skipped}{' '}
          {text('skipped', '跳过')}
        </p>
      )}
      {reviews.requested + reviews.completed > 0 && (
        <p>
          {text('Reviews', '评审')} · {reviews.requested} {text('pending', '待处理')} ·{' '}
          {reviews.completed} {text('completed', '已完成')}
        </p>
      )}
    </div>
  )
}
