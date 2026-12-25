// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LanState, LanTeamApi } from '../../../../shared/lan-team'
import { LanTeamPage } from './LanTeamPage'
import { useLanTeam } from './use-lan-team'

const wifi = '192.168.1.10'
const vpn = '10.8.3.4'
const invite = `DCV1.${'a'.repeat(40)}`
const discovered = {
  name: 'Nearby',
  teamId: 'id',
  hostKey: 'key',
  address: '192.168.1.11',
  port: 8080
}
const idle: LanState = {
  mode: 'idle',
  addresses: [wifi],
  vpnInterfaces: { [vpn]: 'WireGuard' },
  discovered: [discovered]
}
const command = vi.fn<LanTeamApi['command']>()
const api = { command }
const mount = async () => {
  await act(async () => {
    render(<LanTeamPage api={api} />)
  })
}
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement
const click = async (name: string) =>
  act(async () => {
    fireEvent.click(button(name))
  })
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const selectVpn = () =>
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'VPN address' }), { key: 'w' })
const update = async (state: LanState) => {
  command.mockResolvedValue(state)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  command.mockReset().mockResolvedValue(idle)
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('defaults to LAN, retires drafts across mode changes and never applies a discovery to VPN', async () => {
  await mount()
  expect(button('LAN').getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: /Nearby/ }))
  fill('Device name', 'My laptop')
  fill('One-time invite', invite)
  expect(button('Request to join').disabled).toBe(true)
  await click('VPN')
  expect(screen.queryByText('Scan LAN')).toBeNull()
  expect(screen.queryByText(/Nearby/)).toBeNull()
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  fill('Device name', 'Tester')
  fill('One-time invite', invite)
  expect(button('Request to join').disabled).toBe(true)
  selectVpn()
  expect(button('Request to join').disabled).toBe(false)
  await click('Request to join')
  expect(command).toHaveBeenLastCalledWith({
    type: 'join',
    deviceName: 'Tester',
    invite,
    vpnAddress: vpn
  })
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  fill('One-time invite', invite)
  await click('LAN')
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  expect(button('Scan LAN')).toBeDefined()
})

it('requires explicit host selection and sends only the chosen VPN address', async () => {
  await mount()
  await click('VPN')
  fill('Team name', 'Studio')
  expect(button('Create team').disabled).toBe(true)
  selectVpn()
  command.mockResolvedValueOnce({
    mode: 'hosting',
    addresses: [],
    vpn: true,
    name: 'Studio',
    role: 'host'
  })
  await click('Create team')
  expect(command).toHaveBeenLastCalledWith({
    type: 'host',
    name: 'Studio',
    address: vpn,
    vpn: true
  })
  expect(screen.getByRole('heading', { name: /VPN · Hosting · Studio/ })).toBeTruthy()
})

const replacements: Record<string, string>[] = [{}, { [vpn]: 'Other' }, { '10.9.1.1': 'WireGuard' }]
it.each(replacements)(
  'invalidates creation and joining on a changed tunnel %# even if it returns',
  async (vpnInterfaces) => {
    await mount()
    await click('VPN')
    fill('Team name', 'Studio')
    fill('Device name', 'Tester')
    fill('One-time invite', invite)
    selectVpn()
    expect(button('Create team').disabled).toBe(false)
    expect(button('Request to join').disabled).toBe(false)
    await update({ ...idle, vpnInterfaces })
    expect(button('Create team').disabled).toBe(true)
    expect(button('Request to join').disabled).toBe(true)
    if (!Object.keys(vpnInterfaces).length) {
      expect(screen.getByText(/No VPN address/)).toBeDefined()
    }
    await update(idle)
    expect(button('Create team').disabled).toBe(true)
    expect(button('Request to join').disabled).toBe(true)
    expect(command.mock.calls.every(([cmd]) => cmd.type === 'status')).toBe(true)
  }
)

it('rejects LAN and malformed invites, clears credentials and fails closed after network loss', async () => {
  await mount()
  await click('VPN')
  selectVpn()
  fill('Device name', 'Tester')
  for (const value of [`DCT1.${'a'.repeat(42)}`, 'DCV1.short', 'DCV1.???']) {
    fill('One-time invite', value)
    expect(button('Request to join').disabled).toBe(true)
    expect(screen.getByRole('alert').textContent).toContain('DCV1.')
  }
  fill('One-time invite', invite)
  command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'network' })
  await click('Request to join')
  expect(screen.getByRole('alert').textContent).toContain('VPN unavailable')
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  await update(idle)
  fill('One-time invite', invite)
  expect(button('Request to join').disabled).toBe(true)
})

it('coalesces idle polls with equal VPN adapters and updates when the adapter changes', async () => {
  // Only discover returns offers. Regular status polls return the current adapters.
  command.mockImplementation(async () => ({
    mode: 'idle' as const,
    addresses: [wifi],
    vpnInterfaces: { [vpn]: 'WireGuard' }
  }))
  const { result } = renderHook(() => useLanTeam(api))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
  const first = result.current.state
  expect(first?.vpnInterfaces).toEqual(idle.vpnInterfaces)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2500)
  })
  expect(command).toHaveBeenCalledTimes(3)
  expect(result.current.state).toBe(first)
  await update({ mode: 'idle', addresses: [wifi], vpnInterfaces: {} })
  expect(result.current.state).not.toBe(first)
  expect(result.current.state?.vpnInterfaces).toEqual({})
})

const endpoint = 'https://relay.example.test:8443'
const relayInvite = `DCR1.${'b'.repeat(40)}`
const relay: NonNullable<LanState['relay']> = {
  endpoint,
  role: 'host',
  status: 'online',
  authenticated: true,
  sync: 'current'
}

it('requires an explicit HTTPS origin, drops direct routes, and binds pause and reconnect to the team', async () => {
  await mount()
  await click('Relay')
  expect(screen.queryByText('Scan LAN')).toBeNull()
  expect(screen.queryByText(/Nearby/)).toBeNull()
  expect(screen.queryByRole('combobox')).toBeNull()
  fill('Team name', 'Studio')
  fill('Device name', 'Desk')
  fill('One-time invite', relayInvite)
  for (const value of [
    '',
    'http://relay.example.test',
    'https://me:secret@relay.example.test',
    `${endpoint}/?key=secret`
  ]) {
    fill('Relay endpoint', value)
    expect(button('Create team').disabled).toBe(true)
    expect(button('Request to join').disabled).toBe(true)
    expect(document.body.textContent).not.toContain('secret')
  }
  fill('Relay endpoint', endpoint)
  expect(command).toHaveBeenCalledTimes(1)
  const teamId = 'studio'
  command.mockResolvedValueOnce({ mode: 'hosting', role: 'host', addresses: [], relay, teamId })
  await click('Create team')
  expect(command).toHaveBeenLastCalledWith({
    type: 'host',
    name: 'Studio',
    relayEndpoint: endpoint
  })
  expect(screen.getByText(endpoint)).toBeDefined()
  expect(screen.getByText(/Authenticated/)).toBeDefined()
  expect(screen.getByText(/Last poll succeeded/)).toBeDefined()
  command.mockResolvedValueOnce({
    mode: 'disconnected',
    addresses: [],
    teamId,
    pausedTeamId: teamId,
    relay: { ...relay, status: 'paused', authenticated: false, sync: 'stopped' }
  })
  await click('Pause network')
  expect(command).toHaveBeenLastCalledWith({ type: 'stop', teamId })
  expect(screen.getByText(/Paused/)).toBeDefined()
  await click('Reconnect')
  expect(command).toHaveBeenLastCalledWith({ type: 'resume', teamId })
})

it('never guesses a relay from an invite or uses it in a direct mode', async () => {
  await mount()
  fill('Device name', 'Desk')
  fill('One-time invite', relayInvite)
  expect(button('Request to join').disabled).toBe(true)
  await click('VPN')
  selectVpn()
  fill('Device name', 'Desk')
  fill('One-time invite', relayInvite)
  expect(button('Request to join').disabled).toBe(true)
  await click('Relay')
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  fill('Device name', 'Desk')
  fill('Relay endpoint', endpoint)
  for (const value of [invite, `DCT1.${'a'.repeat(40)}`, 'DCR1.short']) {
    fill('One-time invite', value)
    expect(button('Request to join').disabled).toBe(true)
  }
  fill('One-time invite', relayInvite)
  await click('Request to join')
  expect(command).toHaveBeenLastCalledWith({
    type: 'join',
    deviceName: 'Desk',
    invite: relayInvite,
    relayEndpoint: endpoint
  })
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  await click('LAN')
  await click('Relay')
  expect((screen.getByLabelText('Relay endpoint') as HTMLInputElement).value).toBe('')
})

it.each([
  ['unreachable', 'Endpoint unreachable'],
  ['authentication', 'Authentication failed'],
  ['denied', 'Access denied'],
  ['host_offline', 'Host offline'],
  ['expired', 'Invite expired'],
  ['unavailable', 'Relay unavailable'],
  ['sync', 'Synchronization failed']
] as const)(
  'shows the %s diagnostic without echoing sensitive values',
  async (diagnostic, label) => {
    command.mockResolvedValue({
      mode: 'reconnecting',
      error: 'network',
      addresses: [],
      invitation: relayInvite,
      relay: {
        ...relay,
        role: 'member',
        endpoint: `${endpoint}/?token=secret`,
        status: 'retrying',
        sync: 'pending',
        authenticated: false,
        diagnostic
      }
    })
    await mount()
    expect(screen.getByRole('alert').textContent).toContain(label)
    expect(document.body.textContent).not.toContain('secret')
    expect(document.body.textContent).not.toContain(relayInvite)
    expect(screen.getByText(/Member/)).toBeDefined()
    expect(screen.getByText(/Retrying/)).toBeDefined()
  }
)

it('keeps a failed first join visible through idle polls without replaying the invite', async () => {
  command.mockResolvedValueOnce({
    mode: 'joining',
    addresses: [],
    relay: { ...relay, role: 'member', status: 'connecting', authenticated: false, sync: 'pending' }
  })
  await mount()
  await update({
    mode: 'idle',
    addresses: [],
    error: 'network',
    relay: {
      ...relay,
      role: 'member',
      status: 'offline',
      diagnostic: 'host_offline',
      authenticated: false,
      sync: 'stopped'
    }
  })
  await update(idle)
  expect(button('Relay').getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('alert').textContent).toContain('Host offline')
  expect((screen.getByLabelText('Relay endpoint') as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('One-time invite') as HTMLInputElement).value).toBe('')
  await click('LAN')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(command.mock.calls.every(([input]) => input.type === 'status')).toBe(true)
})

it('retires a private invitation when the endpoint or selected team changes', async () => {
  const hosting: LanState = { mode: 'hosting', addresses: [], teamId: 'first', role: 'host', relay }
  command.mockResolvedValueOnce(hosting)
  await mount()
  for (const other of [
    { ...hosting, relay: { ...relay, endpoint: 'https://another.example.test' } },
    { ...hosting, teamId: 'next' }
  ]) {
    command.mockResolvedValueOnce({
      ...hosting,
      invitation: relayInvite,
      expiresAt: Date.now() + 9000
    })
    await click('Create invite')
    expect(button('Copy invite')).toBeDefined()
    await update(other)
    expect(screen.queryByText('Copy invite')).toBeNull()
    await update(hosting)
  }
})
