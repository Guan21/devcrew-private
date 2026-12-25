import { useEffect, useId, useState } from 'react'
import { relayEndpoint, type LanState } from '../../../../shared/lan-team'
import { Button } from '../ui/button'
import { Label } from '../ui/label'
import { Input } from '../ui/input'
import { LanTeamSetup, useLanText, type Controls } from './LanTeamControls'

export function ConnectionSetup({ state, send, failure }: Controls & { failure?: string }) {
  const text = useLanText()
  const [transport, setTransport] = useState<'LAN' | 'VPN' | 'Relay'>(state.relay ? 'Relay' : 'LAN')
  const [endpoint, setEndpoint] = useState('')
  const id = useId()
  const valid = transport === 'Relay' && relayEndpoint.safeParse(endpoint.trim()).success
  // A failed first join returns to idle. Keep its diagnosis until a new attempt.
  const [lastFailure, setLastFailure] = useState(failure)
  useEffect(() => {
    if (failure) {
      setLastFailure(failure)
    }
  }, [failure])
  return (
    <div className="space-y-3">
      <div role="group" aria-label={text('Connection type', '连接方式')} className="flex gap-1">
        {(['LAN', 'VPN', 'Relay'] as const).map((mode) => {
          const selected = transport === mode
          return (
            <Button
              key={mode}
              type="button"
              size="sm"
              variant={selected ? 'secondary' : 'ghost'}
              aria-pressed={selected}
              onClick={() => {
                if (transport !== mode) {
                  setTransport(mode)
                  setEndpoint('')
                  setLastFailure(undefined)
                }
              }}
            >
              {mode}
            </Button>
          )
        })}
      </div>
      {transport === 'Relay' ? (
        <div className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor={id}>{text('Relay endpoint', '中继服务地址')}</Label>
            <p className="text-xs text-muted-foreground">
              {text(
                'Use one approved HTTPS endpoint for the whole team. Joining still requires an invite and host approval.',
                '团队成员和主机须使用同一个已获授权的 HTTPS 地址。加入团队仍需邀请码和主机批准。'
              )}
            </p>
          </div>
          <Input
            id={id}
            type="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://relay.example.com"
            aria-invalid={!!endpoint && !valid}
            value={endpoint}
            onChange={(e) => {
              setEndpoint(e.target.value)
              setLastFailure(undefined)
            }}
          />
          {endpoint && !valid && (
            <p role="alert" className="text-xs text-destructive">
              {text(
                'Enter https:// followed by the host and optional port only. Omit credentials, paths and the trailing slash.',
                '请仅输入 https://、主机名及可选端口，省略凭据、路径和末尾的斜杠。'
              )}
            </p>
          )}
          {lastFailure && (
            <p role="alert" className="text-destructive">
              {lastFailure}
            </p>
          )}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {transport === 'VPN'
            ? text(
                'Use a trusted VPN that allows devices to reach each other. Paste a VPN invite and wait for host approval.',
                '请使用允许设备互访的可信 VPN。加入团队时，粘贴 VPN 邀请码并等待主机批准。'
              )
            : text(
                'Use a trusted LAN to share task updates and reviews. Each engineer controls their own agents.',
                '在可信局域网内手动共享任务与复核进度。每位工程师独立管理自己的 Agent。'
              )}
        </p>
      )}
      <LanTeamSetup
        key={transport}
        route={transport === 'Relay' ? { relayEndpoint: valid ? endpoint.trim() : '' } : transport}
        state={state}
        send={(input) => {
          setLastFailure(undefined)
          send(input)
        }}
      />
    </div>
  )
}

export function RelayStatus({ relay }: { relay: NonNullable<LanState['relay']> }) {
  const text = useLanText()
  const status = {
    online: text('Online', '在线'),
    offline: text('Offline', '离线'),
    retrying: text('Retrying…', '正在重试…'),
    connecting: text('Connecting…', '正在连接…'),
    paused: text('Paused', '已暂停')
  }
  const sync = {
    pending: text('Sync pending', '等待同步'),
    current: text('Last poll succeeded', '最近一次收取成功'),
    stopped: text('Sync stopped', '同步已停止')
  }
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      {relayEndpoint.safeParse(relay.endpoint).success && (
        <code className="select-text break-all">{relay.endpoint}</code>
      )}
      <span>
        {relay.role === 'host' ? text('Team host', '团队主机') : text('Member device', '成员设备')}
      </span>
      <span>{status[relay.status]}</span>
      <span>
        {relay.authenticated
          ? text('Authenticated by relay', '中继认证成功')
          : text('Device not authenticated', '尚未通过中继认证')}
      </span>
      <span>{sync[relay.sync]}</span>
    </div>
  )
}
