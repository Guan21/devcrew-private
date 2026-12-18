import { useState } from 'react'
import {
  MAX_LAN_ASSIGNMENTS,
  MAX_LAN_OWNER_HISTORY,
  type LanOwnerHistory
} from '../../../../shared/lan-ownership'
import type { LanCommand, LanState } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { AccessTime } from './LanAccessHistory'
import { Choice, useLanText } from './LanTeamControls'

type Props = { state: LanState; busy: boolean; send: (command: LanCommand) => Promise<void> }
type Change = (taskId: string, id: string | null) => void

function AssignmentForm({
  tasks,
  assigned,
  devices,
  self,
  host,
  busy,
  change
}: {
  tasks: string[]
  assigned: Map<string, string>
  devices: Map<string, string>
  self: string
  host: boolean
  busy: boolean
  change: Change
}) {
  const text = useLanText()
  const [open, toggle] = useState(false)
  const [task, selectTask] = useState('')
  const [target, selectDevice] = useState('')
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={busy}
        onClick={() => toggle(true)}
      >
        {host ? text('Assign or transfer', '分配或转交') : text('Claim a task', '认领任务')}
      </Button>
    )
  }
  const current = assigned.get(task)
  const next = host ? target : self
  const valid = tasks.includes(task) && devices.has(next) && next !== current
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-2" disabled={busy}>
      <Choice
        title={host ? text('Task to assign', '待分配任务') : text('Unassigned task', '未分配任务')}
        value={tasks.includes(task) ? task : ''}
        options={Object.fromEntries(tasks.map((id) => [id, id]))}
        change={(id) => {
          selectTask(id)
          selectDevice('')
        }}
      />
      {host && (
        <Choice
          title={text('Owner device', '负责设备')}
          value={devices.has(target) && target !== current ? target : ''}
          options={Object.fromEntries([...devices].filter(([id]) => id !== current))}
          change={selectDevice}
        />
      )}
      <Button type="button" size="sm" disabled={!valid || busy} onClick={() => change(task, next)}>
        {!host
          ? text('Claim task', '确认认领')
          : current
            ? text('Transfer task', '转交任务')
            : text('Assign task', '分配任务')}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => {
          toggle(false)
          selectTask('')
          selectDevice('')
        }}
      >
        {text('Cancel', '取消')}
      </Button>
    </fieldset>
  )
}

function History({ history }: { history: LanOwnerHistory }) {
  const text = useLanText()
  const labels = {
    assign: text('Assigned', '已分配'),
    transfer: text('Transferred', '已转交'),
    claim: text('Claimed', '已认领'),
    release: text('Released', '已解除'),
    retire: text('Access changed, assignment retired', '授权变更，已自动解除')
  }
  return (
    <details className="space-y-1 text-xs">
      <summary className="cursor-pointer">{text('Ownership history', '负责人变更记录')}</summary>
      {history.hasMore && (
        <p className="text-muted-foreground">
          {text(
            `Showing the latest ${MAX_LAN_OWNER_HISTORY} changes.`,
            `仅显示最近 ${MAX_LAN_OWNER_HISTORY} 条变更。`
          )}
        </p>
      )}
      <ol className="max-h-52 divide-y divide-border overflow-y-auto scrollbar-sleek">
        {history.entries.slice(0, MAX_LAN_OWNER_HISTORY).map((row) => (
          <li key={row.revision} className="space-y-1 break-all py-2">
            <div className="flex flex-wrap items-baseline gap-2">
              <strong>{labels[row.action]}</strong>
              <bdi>{row.taskId}</bdi>
              <span>v{row.revision}</span>
              <AccessTime
                value={row.recordedAt}
                fallback={text('Time unavailable', '时间暂无记录')}
              />
            </div>
            <p>
              {text('Owner device', '负责设备')} ·{' '}
              <code className="select-text">{row.previousDeviceId ?? '—'}</code> →{' '}
              <code className="select-text">{row.deviceId ?? '—'}</code>
            </p>
            {row.operatorId && (
              <p className="text-muted-foreground">
                {text('Changed by device', '操作设备')} ·{' '}
                <code className="select-text">{row.operatorId}</code>
              </p>
            )}
          </li>
        ))}
      </ol>
    </details>
  )
}

export function LanOwners({ state, busy, send }: Props) {
  const text = useLanText()
  const { collaboration, teamId, deviceId, mode, role, snapshot, ownerHistory } = state
  const ownership = collaboration?.ownership
  const host = mode === 'hosting' && role === 'host'
  if (
    !collaboration ||
    !ownership ||
    !teamId ||
    !deviceId ||
    !role ||
    !snapshot ||
    state.error ||
    (!host && (mode !== 'connected' || role === 'host'))
  ) {
    return null
  }
  const { projectId } = snapshot
  const { sessionId } = collaboration
  const { assignments, revision } = ownership
  const history =
    host && ownerHistory?.projectId === projectId && ownerHistory.entries.length
      ? ownerHistory
      : undefined
  const tasks = snapshot.tasks.filter((t) => t.projectId === projectId).map((t) => t.taskId)
  const ids = new Set(tasks)
  const visible = assignments.filter((row) => ids.has(row.taskId))
  const assigned = new Map(visible.map((row) => [row.taskId, row.deviceId]))
  const full = assignments.length >= MAX_LAN_ASSIGNMENTS
  const writable = host || role === 'member' || role === 'tech-lead'
  const available = writable ? tasks.filter((id) => (assigned.has(id) ? host : !full)) : []
  if (!visible.length && !available.length && !history) {
    return null
  }
  const devices = new Map([[deviceId, `${text('You', '本机')} · ${deviceId}`]])
  if (host) {
    for (const member of state.members ?? []) {
      if (
        member.id !== deviceId &&
        !member.projectRestricted &&
        (member.role === 'member' || member.role === 'tech-lead')
      ) {
        devices.set(member.id, `${member.name} · ${member.id}`)
      }
    }
  }
  const change: Change = (taskId, target) => {
    if (!busy && writable) {
      void send({ type: 'setOwner', teamId, sessionId, revision, taskId, deviceId: target })
    }
  }
  const title = text('Task ownership', '任务负责人')
  return (
    <section aria-label={title} className="min-w-0 space-y-2 border-b px-5 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">{title}</h3>
        {!!available.length && (
          <AssignmentForm
            key={JSON.stringify([teamId, projectId, sessionId, revision, role, deviceId])}
            tasks={available}
            assigned={assigned}
            devices={devices}
            self={deviceId}
            host={host}
            busy={busy}
            change={change}
          />
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {text(
          'Ownership identifies a device. Assignment leaves task status and agent controls unchanged.',
          '以设备标识负责人。分配任务不会改变任务状态或 Agent 控制权。'
        )}
      </p>
      {full && writable && (
        <p className="text-xs text-muted-foreground">
          {text(
            `All ${MAX_LAN_ASSIGNMENTS} assignments are in use.`,
            `已达到 ${MAX_LAN_ASSIGNMENTS} 条分配上限。`
          )}
        </p>
      )}
      {!!visible.length && (
        <ul className="max-h-64 divide-y divide-border overflow-y-auto scrollbar-sleek">
          {visible.map((row) => (
            <li
              key={row.taskId}
              className="flex flex-wrap items-center gap-2 break-all py-2 text-xs"
            >
              <bdi className="font-medium">{row.taskId}</bdi>
              <bdi className="mr-auto select-text text-muted-foreground">
                {devices.get(row.deviceId) ?? row.deviceId}
              </bdi>
              {writable && (host || row.deviceId === deviceId) && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => change(row.taskId, null)}
                >
                  {host ? text('Unassign', '解除分配') : text('Release task', '放弃认领')}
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
