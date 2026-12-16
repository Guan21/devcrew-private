import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  MAX_LAN_PROJECTS,
  type LanState,
  type LanCommand,
  type LanTeamApi
} from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { LanTeamSetup, LanTeamDevices, useLanText, useRoleNames } from './LanTeamControls'
import { LanTeamActivity, LanTeamInvite } from './LanTeamActivity'
import { ProjectMapViews, type TeamView } from './ProjectMapViews'
import type { MapWorkspace } from './map-workspace'
import { LanCollaboration } from './LanCollaboration'
import { LanHandoffs } from './LanHandoffs'

function nextView(previous: LanState | undefined, next: LanState, action: LanCommand['type']) {
  if (next.error) {
    return {
      mode: next.mode,
      addresses: next.addresses,
      error: next.error,
      teamId: next.teamId,
      pausedTeamId: next.pausedTeamId
    }
  }
  if (
    (action === 'status' ||
      action === 'sync' ||
      action === 'share' ||
      action === 'handoff' ||
      action === 'dismissHandoff') &&
    previous?.mode === next.mode
  ) {
    if (next.mode === 'idle') {
      return { ...next, discovered: previous.discovered }
    }
    if (
      next.mode === 'hosting' &&
      next.snapshot?.projectId === previous.snapshot?.projectId &&
      previous.expiresAt &&
      previous.expiresAt > Date.now() &&
      !next.pending?.some((device) => !previous.pending?.some((old) => old.id === device.id))
    ) {
      return { ...next, invitation: previous.invitation, expiresAt: previous.expiresAt }
    }
  }
  return next
}

function useLanTeam(api: LanTeamApi) {
  const [state, setState] = useState<LanState>()
  const [busy, setBusy] = useState(false)
  const [uncertainProject, setUncertainProject] = useState<string>()
  const inFlight = useRef<LanCommand | undefined>(undefined)
  const withdrawal = useRef<Extract<LanCommand, { type: 'unshare' }> | undefined>(undefined)
  const text = useLanText()
  const handoffMessage = text('Handoff accepted by the team host', '团队主机已接收交接')
  const handoffUnknown = text(
    'Handoff delivery is uncertain. Check with the recipient before resending.',
    '交接结果未知，请先与接收方核对再重新发送。'
  )
  const withdraw = useCallback(() => {
    const command = withdrawal.current
    withdrawal.current = undefined
    if (command) {
      void api.command(command).catch(() => {})
    }
  }, [api])
  const send = useCallback(
    async (command: LanCommand, projectId?: string) => {
      if (command.type === 'unshare') {
        if (withdrawal.current?.shareId === command.shareId) {
          withdraw()
        }
        return
      }
      if (inFlight.current && (command.type === 'status' || inFlight.current.type !== 'status')) {
        return
      }
      // A user operation supersedes any outstanding status read.
      inFlight.current = command
      if (command.type === 'share') {
        const { teamId, sessionId, shareId } = command
        withdrawal.current = { type: 'unshare', teamId, sessionId, shareId }
      }
      const timeout =
        command.type === 'status'
          ? setTimeout(() => {
              if (inFlight.current === command) {
                inFlight.current = undefined
                setState({ mode: 'idle', addresses: [], error: 'unavailable' })
              }
            }, 5000)
          : undefined
      if (command.type !== 'status') {
        setBusy(true)
        if (command.type === 'leave' || command.type === 'stop') {
          setState(undefined)
        }
      }
      try {
        const next = await api.command(command)
        if (inFlight.current !== command) {
          return
        }
        setState((previous) => nextView(previous, next, command.type))
        if (
          command.type === 'publish' &&
          (next.error === 'outcome_unknown' || next.error === 'unavailable')
        ) {
          setUncertainProject(projectId)
        } else if ((!next.error && next.mode === 'idle') || command.type === 'select') {
          setUncertainProject(undefined)
        } else if (next.snapshot) {
          setUncertainProject((previous) =>
            previous === next.snapshot?.projectId ? previous : undefined
          )
        }
        if (command.type === 'handoff') {
          if (!next.error) {
            toast.success(handoffMessage)
          } else if (next.error === 'outcome_unknown' || next.error === 'unavailable') {
            toast.warning(handoffUnknown)
          }
        }
        if (command.type === 'publish' && !next.error) {
          toast.success(`✓ ${command.taskId}`)
        }
      } catch {
        if (inFlight.current === command) {
          if (command.type === 'publish') {
            setUncertainProject(projectId)
          } else if (command.type === 'handoff') {
            toast.warning(handoffUnknown)
          }
          setState({ mode: 'idle', addresses: [], error: 'unavailable' })
        }
      } finally {
        clearTimeout(timeout)
        if (inFlight.current === command) {
          inFlight.current = undefined
          setBusy(false)
        }
      }
    },
    [api, withdraw, handoffMessage, handoffUnknown]
  )
  useEffect(() => {
    void send({ type: 'status' })
    const timer = setInterval(() => void send({ type: 'status' }), 1000)
    return () => {
      inFlight.current = undefined
      clearInterval(timer)
    }
  }, [send])
  const expiresAt = state?.expiresAt
  useEffect(() => {
    if (!expiresAt) {
      return
    }
    const timer = setTimeout(
      () => {
        setState((previous) =>
          previous?.expiresAt === expiresAt
            ? { ...previous, invitation: undefined, expiresAt: undefined }
            : previous
        )
      },
      Math.max(0, expiresAt - Date.now())
    )
    return () => clearTimeout(timer)
  }, [expiresAt])
  return {
    state,
    busy,
    send: (command: LanCommand) => send(command, state?.snapshot?.projectId),
    uncertainProject,
    withdraw,
    dismissWarning: () => setUncertainProject(undefined)
  }
}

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
    idle: text('LAN Team', '局域网团队'),
    hosting: text('Hosting', '本机已创建团队'),
    joining: text('Waiting for approval', '等待批准'),
    connected: text('Connected', '已连接'),
    reconnecting: text('Reconnecting…', '正在重连…'),
    disconnected: text('Disconnected', '已断开')
  }
  const errors = {
    unavailable: text('Team service unavailable', '团队服务不可用'),
    denied: text('Permission denied or cancelled', '权限不足或操作已取消'),
    invalid: text('Check the name, task ID or invite', '请检查名称、任务 ID 或邀请码'),
    busy: text('Another operation is in progress', '其他操作正在进行'),
    network: text('Network unavailable', '网络不可用'),
    expired: text('Invite expired', '邀请码已过期'),
    storage: text('Cannot access team storage', '无法访问团队存储'),
    outcome_unknown: text(
      'Update outcome unknown. Check Task evidence before sending again.',
      '更新结果未知。请在重新发送前核对任务证据。'
    ),
    conflict: text('Conflict. Check the latest team state.', '操作冲突，请核对最新团队状态。')
  }
  const active = !error && (mode === 'hosting' || mode === 'connected')
  return (
    <>
      <fieldset
        disabled={busy}
        aria-busy={busy}
        className="min-w-0 space-y-4 border-b px-5 py-4 text-sm"
      >
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="mr-auto break-all text-base font-semibold" aria-live="polite">
            {labels[mode]}
            {name && ` · ${name}`}
            {address && ` · ${address}`}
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
        {error && error !== 'outcome_unknown' && (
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
          error !== 'busy' && <LanTeamSetup state={state} send={send} />}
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
          <LanCollaboration state={state} workspace={workspace} busy={busy} send={send} />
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
