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
