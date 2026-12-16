// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LanState } from '../../../../shared/lan-team'
import { LanTeamDevices } from './LanTeamControls'

const locale = vi.hoisted(() => ({ language: 'en' }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({ i18n: locale }) }))

const projectId = 'lan-team-a'
const operatorId = 'a'.repeat(24)
const deviceId = 'b'.repeat(24)
const at = Date.parse('2026-12-16T12:00:00.000Z')
const change = { sequence: 12, deviceId, operatorId, recordedAt: at, role: 'reviewer' as const }
const accessHistory = { projectId, entries: [change], hasMore: false }
const snapshot = {
  projectId,
  tasks: [],
  summary: {
    total: 0,
    started: 0,
    completed: 0,
    unknown: 0,
    withFailedTests: 0,
    withFailedRuns: 0,
    withRequestedReviews: 0
  }
}
const member = {
  id: deviceId,
  name: 'Laptop',
  online: false,
  role: 'reviewer' as const,
  lastSeenAt: at
}
const host: LanState = {
  mode: 'hosting',
  role: 'host',
  deviceId: operatorId,
  addresses: [],
  snapshot,
  accessHistory
}
const send = vi.fn()
const panel = (state: LanState) => <LanTeamDevices state={state} send={send} />
afterEach(() => {
  locale.language = 'en'
  cleanup()
  send.mockClear()
})

it('shows only the current host project, hiding old records on error, disconnect or a project switch', () => {
  const { rerender } = render(panel(host))
  expect(screen.getByText('Access history')).toBeTruthy()
  for (const patch of [
    { mode: 'connected', role: 'member' },
    { mode: 'disconnected' },
    { role: 'tech-lead' },
    { error: 'storage' },
    { snapshot: undefined },
    { snapshot: { ...snapshot, projectId: 'different' } },
    { accessHistory: undefined }
  ] satisfies Partial<LanState>[]) {
    rerender(panel({ ...host, ...patch }))
    expect(screen.queryByText('Access history')).toBeNull()
    expect(screen.queryByText(deviceId)).toBeNull()
    expect(screen.queryByText('No access changes recorded.')).toBeNull()
  }
})

it('keeps revocations after the last member leaves and displays only the public audit fields', () => {
  const revoked = {
    ...change,
    sequence: 13,
    recordedAt: at + 1000,
    role: null,
    invitation: 'private-value'
  }
  const { container } = render(
    panel({
      ...host,
      members: [],
      accessHistory: { projectId, entries: [revoked, change], hasMore: true }
    })
  )
  const details = container.querySelector('details')!
  expect(details.open).toBe(false)
  details.open = true
  const region = within(screen.getByRole('region', { name: 'Access history' }))
  const rows = region.getAllByRole('listitem')
  expect(rows).toHaveLength(2)
  expect(within(rows[0]).getByText('Access revoked')).toBeTruthy()
  expect(within(rows[1]).getByText('Role set to Reviewer')).toBeTruthy()
  expect(rows[0].querySelector('[data-access-device]')?.textContent).toBe(deviceId)
  expect(rows[0].querySelector('[data-access-operator]')?.textContent).toBe(operatorId)
  expect(rows[0].querySelector('time')?.dateTime).toBe(new Date(at + 1000).toISOString())
  expect(region.getByText(/most recent 20/)).toBeTruthy()
  expect(region.queryByRole('button')).toBeNull()
  expect(container.textContent).not.toContain('private-value')
  expect(send).not.toHaveBeenCalled()
})

it('distinguishes a known empty history from missing history', () => {
  const { container } = render(panel({ ...host, accessHistory: { ...accessHistory, entries: [] } }))
  expect(container.textContent).toContain('No access changes recorded.')
  expect(container.textContent).not.toContain('most recent')
})

it('shows the last authentication independently of online status, with an explicit fallback', () => {
  const { container, rerender } = render(panel({ ...host, members: [member] }))
  const row = () => container.querySelector('[data-lan-member]')!
  expect(row().textContent).toContain('Offline')
  expect(row().textContent).toContain('Last authenticated')
  expect(row().querySelector('time')?.dateTime).toBe(new Date(at).toISOString())
  for (const lastSeenAt of [undefined, null, Number.NaN, Number.MAX_SAFE_INTEGER]) {
    rerender(panel({ ...host, members: [{ ...member, lastSeenAt, online: true }] }))
    expect(row().textContent).toContain('Online')
    expect(row().textContent).toContain('Unavailable')
    expect(row().querySelector('time')).toBeNull()
  }
})

it('uses Chinese labels for the member and history and never renders an invalid timestamp', () => {
  locale.language = 'zh'
  const { container } = render(
    panel({
      ...host,
      members: [member],
      accessHistory: { ...accessHistory, entries: [{ ...change, recordedAt: Number.NaN }] }
    })
  )
  expect(container.textContent).toContain('权限变更记录')
  expect(container.textContent).toContain('最近认证')
  expect(container.textContent).toContain('复核人')
  expect(container.textContent).toContain('暂无记录')
  expect(container.textContent).not.toContain('Invalid Date')
})
it('limits visible history to the newest twenty entries without mutating the source', () => {
  const entries = Array.from({ length: 21 }, (_, index) => ({ ...change, sequence: 21 - index }))
  const { container } = render(panel({ ...host, accessHistory: { ...accessHistory, entries } }))
  const ids = Array.from(container.querySelectorAll('[data-access-sequence]'), (row) =>
    row.getAttribute('data-access-sequence')
  )
  expect(ids).toHaveLength(20)
  expect(ids.at(0)).toBe('21')
  expect(ids.at(-1)).toBe('2')
  expect(entries).toHaveLength(21)
})

it('lets a host remove a blocked pairing without presenting obsolete role, presence or authentication', () => {
  const { container, rerender } = render(
    panel({ ...host, accessHistory: undefined, members: [member] })
  )
  const blocked = { ...member, online: true, projectRestricted: true }
  rerender(panel({ ...host, accessHistory: undefined, members: [blocked] }))
  const members = container.querySelector('details')!
  members.open = true
  const row = within(members)
  expect(row.getByText('Project access blocked')).toBeTruthy()
  expect(row.getByText(deviceId)).toBeTruthy()
  expect(members.textContent).toContain('Laptop')
  expect(members.textContent).not.toMatch(/Online|Offline|Reviewer|Last authenticated|Change role/)
  expect(members.querySelector('time')).toBeNull()
  expect(row.queryByRole('combobox')).toBeNull()
  expect(row.getAllByRole('button')).toHaveLength(1)
  row.getByRole('button', { name: 'Remove' }).click()
  expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'remove', id: deviceId })
  rerender(panel({ ...host, accessHistory: undefined, members: [member] }))
  expect(row.queryByText('Project access blocked')).toBeNull()
  expect(row.getByRole('combobox')).toBeTruthy()
})
