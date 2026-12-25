import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AccessTime, LanAccessHistory } from './LanAccessHistory'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select'
import type { LanCommand, LanMember, LanRole, LanState } from '../../../../shared/lan-team'

export function useLanText() {
  const { i18n } = useTranslation()
  return (en: string, zh: string) => (i18n?.language === 'zh' ? zh : en)
}

export type Controls = {
  state: LanState
  send: (input: LanCommand) => void
}

export function Choice({
  title,
  value,
  change,
  options
}: {
  title: string
  value: string
  change: (value: string) => void
  options: Record<string, string>
}) {
  return (
    <Select value={value} onValueChange={change}>
      <SelectTrigger aria-label={title} size="sm" className="max-w-full">
        <SelectValue placeholder={title} />
      </SelectTrigger>
      <SelectContent>
        {Object.entries(options).map(([key, label]) => (
          <SelectItem key={key} value={key}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

export function LanTeamSetup({
  state,
  send,
  route
}: Controls & { route: 'LAN' | 'VPN' | { relayEndpoint: string } }) {
  const vpn = route === 'VPN'
  const lan = route === 'LAN'
  const relay = typeof route === 'object' ? route : null
  const text = useLanText()
  const [team, setTeam] = useState('')
  const [device, setDevice] = useState('')
  const [invite, setInvite] = useState('')
  const names = vpn ? state.vpnInterfaces : state.interfaceNames
  const addresses = relay ? [] : vpn ? Object.keys(names ?? {}) : state.addresses
  const options = Object.fromEntries(
    addresses.map((ip) => {
      const name = names?.[ip]
      return [ip, name ? `${name} · ${ip}` : ip]
    })
  )
  const selection = (ip: string, explicit: boolean) => ({
    ip,
    name: names?.[ip],
    explicit
  })
  const [selected, setSelected] = useState(() =>
    !vpn && addresses.length === 1 ? selection(addresses[0], false) : null
  )
  const [choice, setChoice] = useState('')
  const address =
    selected &&
    (selected.explicit || (!vpn && addresses.length === 1)) &&
    addresses.includes(selected.ip) &&
    names?.[selected.ip] === selected.name
      ? selected.ip
      : ''
  if (selected && !address) {
    setSelected(null)
  }
  const found = lan ? state.discovered?.find((o) => JSON.stringify(o) === choice) : undefined
  const code = invite.trim()
  const wrongInvite =
    !!code &&
    (relay
      ? !/^DCR1\.[\w-]{32,1024}$/.test(code)
      : vpn
        ? !/^DCV1\.[\w-]{32,1024}$/.test(code)
        : /^DC[VR]1\./.test(code))
  const addressPicker = addresses.length ? (
    <div className="space-y-1">
      <p>
        {vpn
          ? text('This device’s VPN address', '本机 VPN 地址')
          : text('Host LAN address', '主机局域网地址')}
      </p>
      <Choice
        title={vpn ? text('VPN address', 'VPN 地址') : text('LAN address', '局域网地址')}
        value={address}
        change={(ip) => setSelected(selection(ip, true))}
        options={options}
      />
      {!address && (
        <p className="text-xs text-muted-foreground" role="status">
          {vpn
            ? text(
                'Select the local VPN adapter before creating or joining a team.',
                '创建或加入团队前，请选择本机 VPN 网卡。'
              )
            : text('Choose the network shared with your team.', '请选择与团队其他设备相同的网络。')}
        </p>
      )}
    </div>
  ) : (
    <p role="status">
      {vpn
        ? text(
            'No VPN address available. Connect to your VPN and check its IPv4 address.',
            '未找到可用的 VPN 地址。请连接 VPN 并检查其 IPv4 地址。'
          )
        : text('No LAN address available', '未找到局域网地址')}
    </p>
  )
  return (
    <div className="space-y-4">
      {vpn && addressPicker}
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-3 rounded-xl border bg-card p-4 text-card-foreground">
          <h2 className="flex h-8 items-center font-medium">{text('Create a team', '创建团队')}</h2>
          <label className="block space-y-1">
            {text('Team name', '团队名称')}
            <Input maxLength={48} value={team} onChange={(e) => setTeam(e.target.value)} />
          </label>
          {lan && addressPicker}
          <Button
            size="sm"
            disabled={!(relay ? relay.relayEndpoint : address) || !team.trim()}
            onClick={() =>
              send({
                type: 'host',
                name: team.trim(),
                ...(relay ?? { address, ...(vpn ? { vpn: true as const } : {}) })
              })
            }
          >
            {text('Create team', '创建团队')}
          </Button>
        </section>
        <section className="space-y-3 rounded-xl border bg-card p-4 text-card-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-medium">{text('Join a team', '加入团队')}</h2>
            {lan && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setChoice('')
                  send({ type: 'discover' })
                }}
              >
                {text('Scan LAN', '扫描局域网')}
              </Button>
            )}
          </div>
          {choice && !found && (
            <p role="status" className="text-xs text-muted-foreground">
              {text(
                'The selected team is no longer listed. Scan again before joining.',
                '已选团队不在当前列表中。请重新扫描后再加入。'
              )}
            </p>
          )}
          {lan && state.discovered && (
            <div className="space-y-2 text-xs">
              {state.discovered.length
                ? text(
                    'Optional check only. An invite and host approval are still required.',
                    '扫描仅供核对。加入仍需邀请码和主机批准。'
                  )
                : text(
                    'No team found. You can still paste an invite.',
                    '没有发现团队，也可直接粘贴邀请码。'
                  )}
              {state.discovered.map((offer) => {
                const key = JSON.stringify(offer)
                return (
                  <Button
                    className="h-auto w-full justify-start whitespace-normal break-all text-left"
                    variant="outline"
                    key={key}
                    aria-pressed={choice === key}
                    onClick={() => setChoice(choice === key ? '' : key)}
                  >
                    {choice === key ? '✓ ' : ''}
                    {offer.name} · {offer.address}:{offer.port} · {offer.teamId}
                  </Button>
                )
              })}
            </div>
          )}
          <label className="block space-y-1">
            {text('Device name', '设备名称')}
            <Input maxLength={48} value={device} onChange={(e) => setDevice(e.target.value)} />
          </label>
          <label className="block space-y-1">
            {text('One-time invite', '一次性邀请码')}
            <Input
              autoComplete="off"
              spellCheck={false}
              type="password"
              aria-invalid={wrongInvite}
              value={invite}
              onChange={(e) => setInvite(e.target.value)}
            />
          </label>
          {wrongInvite && (
            <p role="alert" className="text-xs text-destructive">
              {relay
                ? text(
                    'Paste a complete Relay invite starting with DCR1.',
                    '请粘贴以 DCR1. 开头的完整中继邀请码。'
                  )
                : code.startsWith('DCR1.')
                  ? text('Select Relay to use this invite.', '请选择 Relay 模式使用此邀请码。')
                  : vpn
                    ? text(
                        'Paste a complete VPN invite starting with DCV1.',
                        '请粘贴以 DCV1. 开头的完整 VPN 邀请码。'
                      )
                    : text('Select VPN to use this invite.', '请选择 VPN 模式使用此邀请码。')}
            </p>
          )}
          <Button
            size="sm"
            variant="outline"
            disabled={
              !device.trim() ||
              !code ||
              wrongInvite ||
              (relay ? !relay.relayEndpoint : vpn ? !address : !!choice && !found)
            }
            onClick={() => {
              send({
                type: 'join',
                deviceName: device.trim(),
                invite: code,
                ...(relay ?? (vpn ? { vpnAddress: address } : found ? { found } : {}))
              })
              setInvite('')
            }}
          >
            {text('Request to join', '申请加入')}
          </Button>
        </section>
      </div>
    </div>
  )
}

export function useRoleNames() {
  const text = useLanText()
  return {
    member: text('Member', '成员'),
    reviewer: text('Reviewer', '复核人'),
    'tech-lead': text('Tech lead', '技术负责人')
  }
}

function Device({
  device,
  send
}: {
  device: Pick<LanMember, 'name' | 'id'> | LanMember
  send: Controls['send']
}) {
  const text = useLanText()
  const roles = useRoleNames()
  const enrolled = 'role' in device
  const restricted = enrolled && device.projectRestricted
  const managed = enrolled && device.roleManaged
  const current = enrolled ? device.role : undefined
  const [role, setRole] = useState<LanRole>(current ?? 'member')
  const { id, name } = device
  return (
    <li
      data-lan-member={enrolled ? id : undefined}
      className="flex flex-wrap items-center gap-2 border-t py-2"
    >
      <span className="min-w-0 flex-1 basis-48 break-all">
        {name}
        {enrolled && !restricted && (
          <>
            {' '}
            · {device.online ? text('Online', '在线') : text('Offline', '离线')} ·{' '}
            {roles[device.role]}
          </>
        )}
        <code className="block select-text text-xs text-muted-foreground">{id}</code>
        {restricted && (
          <span className="block text-xs font-medium">
            {text('Project access blocked', '项目访问权限已停用')}
          </span>
        )}
        {enrolled && !restricted && (
          <span className="block text-xs text-muted-foreground">
            {text('Last authenticated', '最近认证')} ·{' '}
            <AccessTime
              authentication
              value={device.lastSeenAt}
              fallback={text('Unavailable', '暂无记录')}
            />
          </span>
        )}
      </span>
      {managed && !restricted && (
        <span className="text-xs text-muted-foreground">
          {text('Project-managed role', '由项目管理的角色')}
        </span>
      )}
      {!restricted && !managed && (
        <>
          <Choice
            title={text('Role for ', '角色 ') + id}
            value={role}
            options={roles}
            change={(value) => setRole(value as LanRole)}
          />
          <Button
            size="sm"
            disabled={current === role}
            onClick={() => send({ type: current ? 'role' : 'approve', id, role })}
          >
            {current ? text('Change role', '更改角色') : text('Approve', '批准')}
          </Button>
        </>
      )}
      <Button
        size="sm"
        variant="outline"
        onClick={() => send({ type: current ? 'remove' : 'reject', id })}
      >
        {current ? text('Remove', '移除') : text('Reject', '拒绝')}
      </Button>
    </li>
  )
}

export function LanTeamDevices({ state, send }: Controls) {
  const text = useLanText()
  const roles = useRoleNames()
  if (state.mode !== 'hosting' || state.role !== 'host' || state.error) {
    return null
  }
  const history = state.accessHistory
  return (
    <>
      {!!state.pending?.length && (
        <section>
          <h3 className="mb-2 font-medium">
            {state.vpn || state.relay
              ? text(
                  'Pending approval · Verify the device ID with the engineer first',
                  '待批准 · 请先与工程师核对设备 ID'
                )
              : text(
                  'Pending approval · Compare the device ID in person first',
                  '待批准 · 请先当面核对设备 ID'
                )}
          </h3>
          <ul>
            {state.pending.map((device) => (
              <Device key={device.id} device={device} send={send} />
            ))}
          </ul>
        </section>
      )}
      {!!state.members?.length && (
        <details data-lan-members>
          <summary className="cursor-pointer">
            {text('Members', '成员')} ({state.members.length})
          </summary>
          <ul>
            {state.members.map((device) => (
              <Device
                key={device.id + (device.projectRestricted ? 'blocked' : device.role)}
                device={device}
                send={send}
              />
            ))}
          </ul>
        </details>
      )}
      {history?.projectId && history.projectId === state.snapshot?.projectId && (
        <LanAccessHistory key={history.projectId} history={history} text={text} roles={roles} />
      )}
    </>
  )
}
