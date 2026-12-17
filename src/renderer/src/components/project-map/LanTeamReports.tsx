import { useState } from 'react'
import type { LanReport } from '../../../../shared/lan-collaboration'
import { MAX_LAN_RECENT_EVENTS, type LanCommand, type LanState } from '../../../../shared/lan-team'
import { TEAM_EVENT_TYPES } from '../../../../shared/team-development-event'
import { Button } from '../ui/button'
import { AccessTime } from './LanAccessHistory'
import { Choice, useLanText } from './LanTeamControls'

type Props = {
  state: LanState
  send: (command: LanCommand, projectId: string) => Promise<void>
  busy: boolean
}

function useEventLabels() {
  const text = useLanText()
  return {
    TASK_STARTED: text('Task started', '任务开始'),
    TASK_STATUS_CHANGED: text('Task status changed', '任务状态变更'),
    PLAN_CHANGED: text('Plan changed', '计划变更'),
    SCOPE_CHANGED: text('Scope changed', '范围变更'),
    FILES_CHANGED: text('Files changed', '文件变更'),
    PUBLIC_CONTRACT_CHANGED: text('Public contract changed', '公共接口变更'),
    IMPLEMENTATION_COMPLETED: text('Implementation completed', '实现完成'),
    REVIEW_REQUESTED: text('Review requested', '发起复核'),
    REVIEW_FINDING_CREATED: text('Review finding created', '发现复核问题'),
    REVIEW_FINDING_RESOLVED: text('Review finding resolved', '复核问题已解决'),
    TEST_RESULT: text('Test result', '测试结果'),
    SECURITY_CHECK_RESULT: text('Security check result', '安全检查结果'),
    DEPENDENCY_IMPACT: text('Dependency impact', '依赖影响'),
    HUMAN_DECISION_REQUIRED: text('Human decision required', '待人工决策'),
    HANDOFF_CREATED: text('Handoff created', '创建交接'),
    HANDOFF_ACCEPTED: text('Handoff accepted', '接收交接'),
    PR_READY: text('Pull request ready', '拉取请求已就绪')
  } satisfies Record<LanReport['eventType'], string>
}

export function LanTeamReports({ state, send, busy }: Props) {
  const text = useLanText()
  const labels = useEventLabels()
  const [taskId, selectTask] = useState('')
  const [event, selectEvent] = useState('')
  const [producer, selectProducer] = useState<LanReport['producer']>('human')
  const { collaboration, teamId, deviceId, mode, role, snapshot } = state
  if (
    !collaboration?.reports ||
    !teamId ||
    !deviceId ||
    !snapshot ||
    !role ||
    state.error ||
    (role === 'host' ? mode !== 'hosting' : mode !== 'connected')
  ) {
    return null
  }
  const tasks = new Set(
    snapshot.tasks.filter((t) => t.projectId === snapshot.projectId).map((t) => t.taskId)
  )
  const reports = collaboration.reports
    .filter((row) => tasks.has(row.taskId))
    .slice(0, MAX_LAN_RECENT_EVENTS)
  const allowed = TEAM_EVENT_TYPES.filter(
    (type) =>
      role !== 'reviewer' || type === 'REVIEW_FINDING_CREATED' || type === 'REVIEW_FINDING_RESOLVED'
  )
  const eventType = allowed.find((type) => type === event)
  const producers = {
    human: text('Human', '人工'),
    codex: 'Codex',
    claude: 'Claude Code',
    ci: 'CI'
  } satisfies Record<LanReport['producer'], string>
  const ready = tasks.has(taskId) && !!eventType && !busy
  return (
    <details className="min-w-0 space-y-2 border-b px-5 py-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {text('Task reports', '任务上报记录')} ({reports.length})
      </summary>
      <p className="text-xs text-muted-foreground">
        {text(
          'The team sees the source you select. Self-reports do not run agents or change task status.',
          '团队可查看你选择的来源。手动上报仅作记录，不会启动 Agent 或更改任务状态。'
        )}
      </p>
      {tasks.size ? (
        <fieldset className="flex min-w-0 flex-wrap items-end gap-2" disabled={busy}>
          <div className="min-w-0 space-y-1">
            <p className="text-xs">{text('Task', '任务')}</p>
            <Choice
              title={text('Task to report', '上报任务')}
              value={tasks.has(taskId) ? taskId : ''}
              options={Object.fromEntries(Array.from(tasks, (id) => [id, id]))}
              change={selectTask}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <p className="text-xs">{text('Event', '事件')}</p>
            <Choice
              title={text('Report type', '上报类型')}
              value={eventType ?? ''}
              options={Object.fromEntries(allowed.map((type) => [type, labels[type]]))}
              change={selectEvent}
            />
          </div>
          <div className="min-w-0 space-y-1">
            <p className="text-xs">{text('Source', '来源')}</p>
            <Choice
              title={text('Reported source', '上报来源')}
              value={producer}
              options={producers}
              change={(value) => {
                if (Object.hasOwn(producers, value)) {
                  selectProducer(value as LanReport['producer'])
                }
              }}
            />
          </div>
          <Button
            type="button"
            size="sm"
            disabled={!ready}
            onClick={() => {
              if (ready && eventType) {
                void send(
                  {
                    type: 'report',
                    teamId,
                    sessionId: collaboration.sessionId,
                    taskId,
                    eventType,
                    producer,
                    eventId: crypto.randomUUID(),
                    observedAt: new Date().toISOString()
                  },
                  snapshot.projectId
                )
                selectEvent('')
              }
            }}
          >
            {text('Submit report', '提交上报')}
          </Button>
        </fieldset>
      ) : (
        <p className="text-xs text-muted-foreground">
          {text('Start a team task to add a report.', '请先开始一项团队任务。')}
        </p>
      )}
      {reports.length > 0 && (
        <ol className="max-h-60 divide-y divide-border overflow-y-auto scrollbar-sleek">
          {reports.map((row) => (
            <li key={row.eventId} className="space-y-1 break-all py-2 text-xs">
              <div className="flex flex-wrap items-baseline gap-2">
                <bdi className="font-medium">{row.taskId}</bdi>
                <span>
                  {labels[row.eventType]} · {producers[row.producer]}
                </span>
                <AccessTime
                  value={Date.parse(row.observedAt)}
                  fallback={text('Time unavailable', '时间暂无记录')}
                />
              </div>
              <p className="text-muted-foreground">
                {text('Reporting device', '上报设备')} ·{' '}
                <code className="select-text">{row.deviceId}</code>
              </p>
              <p className="text-muted-foreground">
                {text('Event ID', '事件 ID')} · <code className="select-text">{row.eventId}</code>
              </p>
            </li>
          ))}
        </ol>
      )}
    </details>
  )
}
