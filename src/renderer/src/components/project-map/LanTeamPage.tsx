import { useEffect, useState } from 'react'
import { translate } from '@/i18n/i18n'
import { useLanTeam } from './use-lan-team'
import { MAX_LAN_PROJECTS, type LanState, type LanTeamApi } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { LanTeamDevices, useLanText, useRoleNames } from './LanTeamControls'
import { ConnectionSetup, RelayStatus } from './TeamConnection'
import { LanTeamActivity, LanTeamInvite } from './LanTeamActivity'
import { ProjectMapViews, type TeamView } from './ProjectMapViews'
import type { MapWorkspace } from './map-workspace'
import { LanCollaboration } from './LanCollaboration'
import { LanPrerequisiteUpdates } from './LanPrerequisiteUpdates'
import { LanOwners } from './LanOwners'
import { LanDependencies } from './LanDependencies'
import { LanHandoffs } from './LanHandoffs'
import { LanTeamReports } from './LanTeamReports'

function TeamMap({ snapshot, recentEvents }: Pick<LanState, 'snapshot' | 'recentEvents'>) {
  const [choice, remember] = useState<{ projectId: string; view: TeamView }>()
  // Unmount all evidence and drafts during replay. Only the tab preference survives.
  if (!snapshot) {
    return null
  }
  const { projectId } = snapshot
  if (choice && choice.projectId !== projectId) {
    remember(undefined)
  }
  return (
    <div className="h-full min-h-160">
      <ProjectMapViews
        key={projectId}
        snapshot={snapshot}
        recentEvents={recentEvents}
        initialTeamView={choice?.projectId === projectId ? choice.view : undefined}
        onTeamViewChange={(view) => remember({ projectId, view })}
      />
    </div>
  )
}

export function LanTeamPage({ api, workspace }: { api: LanTeamApi; workspace?: MapWorkspace }) {
  const { state, send, busy, uncertainProject, dismissWarning, withdraw } = useLanTeam(api)
  const binding = JSON.stringify([
    state?.teamId,
    state?.collaboration?.sessionId,
    state?.snapshot?.projectId,
    workspace?.workspaceId,
    workspace?.root,
    workspace?.instanceId,
    workspace?.harnessTarget
  ])
  useEffect(() => withdraw, [binding, withdraw])
  const text = useLanText()
  const roles = useRoleNames()
  if (!state) {
    return (
      <p role="status" className="p-5 text-sm">
        {text('Please wait…', '请稍候…')}
      </p>
    )
  }
  const { mode, role, error, deviceId, name, address, snapshot } = state
  const target = state.teamId ? { teamId: state.teamId } : {}
  const labels = {
    idle: text('LAN Team / VPN / Relay', '局域网团队 / VPN / Relay'),
    hosting: text('Hosting', '本机已创建团队'),
    joining: state.relay ? text('Joining…', '正在加入…') : text('Waiting for approval', '等待批准'),
    connected: text('Connected', '已连接'),
    reconnecting: text('Reconnecting…', '正在重连…'),
    disconnected: text('Disconnected', '已断开')
  }
  const relayFailures = {
    unreachable: text(
      'Endpoint unreachable. Check the address and network.',
      '无法访问中继地址。请检查地址和网络。'
    ),
    authentication: text(
      'Authentication failed. Check the device registration and clock.',
      '身份认证失败。请检查设备注册状态和系统时间。'
    ),
    denied: text(
      'Access denied. Check permissions with the host.',
      '访问被拒绝。请与主机核对权限。'
    ),
    host_offline: text(
      'Host offline. Ask the host to reconnect.',
      '主机离线。请联系主机重新连接。'
    ),
    expired: text('Invite expired. Ask for a new invite.', '邀请码已过期。请索取新邀请码。'),
    unavailable: text('Relay unavailable. Try again later.', '中继服务不可用。请稍后重试。'),
    sync: text(
      'Synchronization failed. Reconnect to refresh team data.',
      '同步失败。请重连以刷新团队数据。'
    )
  }
  const diagnostic = state.relay?.diagnostic && relayFailures[state.relay.diagnostic]
  const connectionFailure =
    diagnostic &&
    (error === 'network' || error === 'denied' || error === 'expired' || error === 'invalid')
  const errors = {
    unavailable: text('Team service unavailable', '团队服务不可用'),
    denied: text('Permission denied or cancelled', '权限不足或操作已取消'),
    invalid: text('Check the name, task ID or invite', '请检查名称、任务 ID 或邀请码'),
    busy: text('Another operation is in progress', '其他操作正在进行'),
    network: state.vpn
      ? text(
          'VPN unavailable. Check your adapter and whether the VPN allows device connections.',
          'VPN 不可用。请检查网卡，并确认 VPN 允许设备互访。'
        )
      : text('Network unavailable', '网络不可用'),
    expired: text('Invite expired', '邀请码已过期'),
    storage: text('Cannot access team storage', '无法访问团队存储'),
    outcome_unknown: text(
      'Update outcome unknown. Check task reports, ownership or evidence before sending again.',
      '更新结果未知。请在重新发送前核对任务上报记录、负责人或任务证据。'
    ),
    conflict: text('Conflict. Check the latest team state.', '操作冲突，请核对最新团队状态。')
  }
  const active = !error && (mode === 'hosting' || mode === 'connected')
  return (
    <>
      <fieldset
        disabled={busy || state.setupBusy}
        aria-busy={busy || !!state.setupBusy}
        className="min-w-0 space-y-4 border-b px-5 py-4 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto break-all text-base font-semibold" aria-live="polite">
            {mode !== 'idle' && state.relay && 'Relay · '}
            {mode !== 'idle' && state.vpn
              ? translate('auto.components.projectMap.lanVpnStatus', 'VPN · {{status}}', {
                  status: labels[mode]
                })
              : labels[mode]}
            {name && ` · ${name}`}
            {!state.relay && address && ` · ${address}`}
            {role && role !== 'host' && ` · ${roles[role]}`}
          </h2>
          {mode === 'disconnected' && state.pausedTeamId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void send({ type: 'park', teamId: state.pausedTeamId! })}
            >
              {text('Save and switch', '保存并切换')}
            </Button>
          )}
          {mode === 'disconnected' && (
            <Button size="sm" onClick={() => void send({ type: 'resume', ...target })}>
              {text('Reconnect', '重新连接')}
            </Button>
          )}
          {mode !== 'idle' && mode !== 'joining' && !state.pausedTeamId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void send({ type: 'stop', ...target })}
            >
              {text('Pause network', '暂停网络')}
            </Button>
          )}
          {(mode === 'disconnected' || mode === 'joining') && (
            <Button
              size="sm"
              variant="destructive"
              onClick={() => void send({ type: 'leave', ...target })}
            >
              {text('Forget connection', '解除配对')}
            </Button>
          )}
        </div>
        {uncertainProject && (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
            <p>{errors.outcome_unknown}</p>
            <Button size="sm" variant="outline" type="button" onClick={dismissWarning}>
              {text('Dismiss warning', '关闭提醒')}
            </Button>
          </div>
        )}
        {state.relay && mode !== 'idle' && <RelayStatus relay={state.relay} />}
        {diagnostic && mode !== 'idle' && (
          <p role="alert" className="text-destructive">
            {diagnostic}
          </p>
        )}
        {error && error !== 'outcome_unknown' && !connectionFailure && (
          <p role="alert" className="text-destructive">
            {errors[error]}
          </p>
        )}
        {mode === 'idle' && !error && !!state.projects?.length && (
          <section className="space-y-2">
            <h3 className="font-medium">{text('Saved teams', '已保存的团队')}</h3>
            <p className="text-xs text-muted-foreground">
              {text(
                'Select a team, then reconnect. Only one team can be active at a time.',
                '选择团队后再重新连接。一次只能连接一个团队。'
              )}
            </p>
            {state.projects.map((entry) => (
              <div key={entry.teamId} className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-auto min-h-8 max-w-full whitespace-normal break-all"
                  onClick={() => void send({ type: 'select', teamId: entry.teamId })}
                >
                  {entry.name}
                </Button>
                <span className="text-xs text-muted-foreground">
                  {entry.hosting ? text('Host', '主机') : text('Joined', '已加入')}
                </span>
                <code className="select-text break-all text-xs">{entry.teamId}</code>
              </div>
            ))}
            {state.projects.length >= MAX_LAN_PROJECTS && (
              <p className="text-xs text-muted-foreground">
                {text(
                  'To make room, select a saved team and forget its connection.',
                  '如需添加团队，请先选择一个已保存的团队并解除配对。'
                )}
              </p>
            )}
          </section>
        )}
        {mode === 'idle' &&
          (state.projects?.length ?? 0) < MAX_LAN_PROJECTS &&
          error !== 'unavailable' &&
          (error !== 'busy' || state.setupBusy) && (
            <ConnectionSetup state={state} send={send} failure={diagnostic} />
          )}
        {mode !== 'idle' && (
          <p className="break-all text-xs text-muted-foreground">
            {(state.teamId || state.pausedTeamId) && (
              <span>
                {text('Team ID', '团队 ID')}{' '}
                <code className="select-text">{state.teamId ?? state.pausedTeamId}</code> ·{' '}
              </span>
            )}
            {deviceId && (
              <span>
                {text('This device', '本机 ID')} <code className="select-text">{deviceId}</code>{' '}
                ·{' '}
              </span>
            )}
            {mode === 'disconnected'
              ? text(
                  'Forgetting removes this pairing on this device.',
                  '解除配对会清除本机的团队绑定。'
                )
              : text(
                  'Returning to Personal keeps the connection. Pause to turn off automatic reconnect.',
                  '返回个人模式会保留连接。暂停网络可关闭自动重连。'
                )}
          </p>
        )}
        {active && mode === 'hosting' && (
          <>
            <LanTeamInvite state={state} send={send} />
            <LanTeamDevices state={state} send={send} />
          </>
        )}
        {active && <LanTeamActivity key={snapshot?.projectId} state={state} send={send} />}
      </fieldset>
      {active && snapshot && state.collaboration && (
        <div key={binding}>
          <LanPrerequisiteUpdates state={state} />
          <LanTeamReports key={role} state={state} send={send} busy={busy} />
          <LanCollaboration state={state} workspace={workspace} busy={busy} send={send} />
          <LanOwners state={state} busy={busy} send={send} />
          <LanDependencies state={state} busy={busy} send={send} />
          <LanHandoffs state={state} busy={busy} send={send} />
        </div>
      )}
      {((active && snapshot) ||
        (mode === 'reconnecting' &&
          state.teamId &&
          (!error || error === 'network' || error === 'outcome_unknown'))) && (
        <TeamMap
          key={state.teamId}
          snapshot={active ? snapshot : undefined}
          recentEvents={active ? state.recentEvents : undefined}
        />
      )}
    </>
  )
}
