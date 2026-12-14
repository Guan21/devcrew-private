import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { LanState, LanCommand, LanTeamApi } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { LanTeamSetup, LanTeamDevices, useLanText, useRoleNames } from './LanTeamControls'
import { LanTeamActivity, LanTeamInvite } from './LanTeamActivity'
import { ProjectMapViews } from './ProjectMapViews'

function nextView(previous: LanState | undefined, next: LanState, action: LanCommand['type']) {
  if (next.error) {
    return { mode: next.mode, addresses: next.addresses, error: next.error }
  }
  if (action === 'status' && previous?.mode === next.mode) {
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
  const inFlight = useRef<LanCommand | undefined>(undefined)
  const send = useCallback(
    async (command: LanCommand) => {
      if (inFlight.current && (command.type === 'status' || inFlight.current.type !== 'status')) {
        return
      }
      // A user operation supersedes any outstanding status read.
      inFlight.current = command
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
        if (command.type === 'publish' && !next.error) {
          toast.success(`✓ ${command.taskId}`)
        }
      } catch {
        if (inFlight.current === command) {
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
    [api]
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
  return { state, send, busy }
}

export function LanTeamPage({ api }: { api: LanTeamApi }) {
  const { state, send, busy } = useLanTeam(api)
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
          {mode === 'disconnected' && (
            <Button size="sm" onClick={() => void send({ type: 'resume' })}>
              {text('Reconnect', '重新连接')}
            </Button>
          )}
          {mode !== 'idle' && mode !== 'disconnected' && mode !== 'joining' && (
            <Button size="sm" variant="outline" onClick={() => void send({ type: 'stop' })}>
              {text('Pause network', '暂停网络')}
            </Button>
          )}
          {(mode === 'disconnected' || mode === 'joining') && (
            <Button size="sm" variant="destructive" onClick={() => void send({ type: 'leave' })}>
              {text('Forget connection', '解除配对')}
            </Button>
          )}
        </div>
        {error && (
          <p role="alert" className="text-destructive">
            {errors[error]}
          </p>
        )}
        {mode === 'idle' && error !== 'unavailable' && error !== 'busy' && (
          <LanTeamSetup state={state} send={send} />
        )}
        {mode !== 'idle' && (
          <p className="break-all text-xs text-muted-foreground">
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
      {active && snapshot && (
        <div className="h-full min-h-160">
          <ProjectMapViews key={snapshot.projectId} snapshot={snapshot} />
        </div>
      )}
    </>
  )
}
