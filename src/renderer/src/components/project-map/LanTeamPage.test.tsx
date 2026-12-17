// @vitest-environment happy-dom
import { act, Profiler } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { LanState, LanTeamApi } from '../../../../shared/lan-team'
import ProjectMapDesktopPage from '../../app-shell/ProjectMapDesktopPage'
import { LanTeamPage } from './LanTeamPage'

const scope = vi.hoisted(() => ({
  repo: { id: 'local-project' } as { id: string } | null,
  scopeKey: 'scope',
  hostId: 'local' as string | null
}))
const workspace = vi.hoisted(() => ({
  activeWorkspaceKey: 'workspace' as string | null,
  settings: { activeRuntimeEnvironmentId: null as string | null },
  openModal: vi.fn(),
  setActiveView: vi.fn()
}))
vi.mock('../../store', () => ({
  useAppStore: (select: (state: typeof workspace) => unknown) => select(workspace)
}))
vi.mock('../../app-shell/use-selected-impact-project', () => ({
  useSelectedImpactProject: () => scope
}))
vi.mock('./OfflineProjectMapPage', () => ({ OfflineProjectMapPage: () => <span>Local data</span> }))
vi.mock('./SelectedPrSourcePanel', () => ({ default: () => null }))
vi.mock('./SessionNativeExecutionPanel', () => ({ SessionNativeExecutionPanel: () => null }))
vi.mock('./LocalRunRecordsPanel', () => ({ LocalRunRecordsPanel: () => null }))
vi.mock('./ProjectMapPage', () => ({
  default: ({ snapshot }: { snapshot: LanState['snapshot'] }) => <span>{snapshot?.projectId}</span>
}))

const idle: LanState = { mode: 'idle', addresses: ['192.168.1.8'] }
const hosting: LanState = {
  ...idle,
  mode: 'hosting',
  role: 'host',
  snapshot: {
    projectId: 'shared-map',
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
}
const command = vi.fn<LanTeamApi['command']>()
const writeClipboardText = vi.fn()
let element: HTMLDivElement, root: Root
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('api', { projectSource: { lanTeam: { command } }, ui: { writeClipboardText } })
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  command.mockReset().mockResolvedValue(idle)
  writeClipboardText.mockReset()
  scope.hostId = 'local'
  scope.scopeKey = 'scope'
  workspace.activeWorkspaceKey = 'workspace'
  workspace.settings.activeRuntimeEnvironmentId = null
  workspace.setActiveView.mockClear()
  workspace.openModal.mockClear()
  scope.repo = { id: 'repo' }
})
afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const mount = () => act(async () => root.render(<LanTeamPage api={{ command }} />))
const tick = (ms = 1000) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const button = (name: string) =>
  Array.from(element.querySelectorAll('button')).find((b) => b.textContent?.includes(name))
const click = (name: string) => act(async () => button(name)!.click())
const fill = (index: number, value: string) =>
  act(async () => {
    const input = element.querySelectorAll('input')[index]
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

const selectMode = (name: string) =>
  act(async () => {
    button(name)!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  })

it('opens Personal by default and returns to the current workspace without contacting Team', async () => {
  await act(async () => root.render(<ProjectMapDesktopPage />))
  expect(button('Personal')?.getAttribute('aria-selected')).toBe('true')
  expect(button('Team')?.getAttribute('aria-selected')).toBe('false')
  await act(async () => button('Team')!.focus())
  await tick(2200)
  expect(element.textContent).toContain('Local data')
  expect(command).not.toHaveBeenCalled()
  await click('Open workspace')
  expect(workspace.setActiveView).toHaveBeenCalledWith('terminal')
  expect(command).not.toHaveBeenCalled()
})

it('clears team drafts, stops status reads and returns to Personal on a project change', async () => {
  const render = () => act(async () => root.render(<ProjectMapDesktopPage />))
  workspace.activeWorkspaceKey = null
  await render()
  expect(button('Open workspace')).toBeUndefined()
  expect(button('Add project')).toBeDefined()
  await click('Add project')
  expect(workspace.openModal).toHaveBeenCalledWith('add-repo')
  expect(command).not.toHaveBeenCalled()
  expect(button('Team')?.getAttribute('aria-selected')).toBe('false')
  await selectMode('Team')
  expect(element.textContent).toContain('LAN Team')
  await fill(2, 'private-invitation')
  await selectMode('Personal')
  expect(element.querySelector('input[type="password"]')).toBeNull()
  await tick(2200)
  expect(command.mock.calls).toEqual([[{ type: 'status' }]])
  await selectMode('Team')
  expect(element.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('')
  scope.scopeKey = 'other-project'
  await render()
  expect(button('Personal')?.getAttribute('aria-selected')).toBe('true')
  await tick(2200)
  expect(command.mock.calls).toEqual([[{ type: 'status' }], [{ type: 'status' }]])
})

it('ignores late team results after switching to Personal', async () => {
  let resolve!: (state: LanState) => void
  command.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    })
  )
  await act(async () => root.render(<ProjectMapDesktopPage />))
  await selectMode('Team')
  await selectMode('Personal')
  await act(async () => resolve(hosting))
  await tick(2000)
  expect(command.mock.calls).toEqual([[{ type: 'status' }]])
  expect(element.textContent).not.toContain('shared-map')
  expect(element.textContent).toContain('Local data')
})

it('isolates personal content and polls only a selected Team tab in a local scope', async () => {
  const render = () => act(async () => root.render(<ProjectMapDesktopPage />))
  command.mockResolvedValue(hosting)
  await render()
  expect(element.textContent).toContain('Local data')
  expect(command).not.toHaveBeenCalled()
  await selectMode('Team')
  expect(element.textContent).toContain('shared-map')
  expect(element.textContent).not.toContain('Local data')
  scope.hostId = 'ssh:remote'
  await render()
  expect(button('Team')).toBeUndefined()
  expect(element.textContent).not.toContain('shared-map')
  await tick(2000)
  expect(command).toHaveBeenCalledTimes(1)
  scope.hostId = null
  await render()
  expect(button('Team')).toBeUndefined()
  scope.repo = null
  await render()
  expect(button('Team')).toBeDefined()
  vi.stubGlobal('api', { projectSource: {} })
  await render()
  expect(button('Team')).toBeUndefined()
})

it('requires a choice for multiple adapters and never falls back to a different address', async () => {
  const wifi = '192.168.1.9'
  const ethernet = '192.168.56.1'
  const multiple: LanState = {
    ...idle,
    addresses: [ethernet, wifi],
    interfaceNames: { [wifi]: 'Wi-Fi', [ethernet]: 'Ethernet' }
  }
  command.mockResolvedValue(multiple)
  await mount()
  await fill(0, 'Studio')
  expect(button('Create team')?.disabled).toBe(true)
  await act(async () => {
    element
      .querySelector('[aria-label="LAN address"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))
  })
  expect(button('Create team')?.disabled).toBe(false)
  await click('Create team')
  expect(command).toHaveBeenLastCalledWith({ type: 'host', name: 'Studio', address: wifi })
  command.mockResolvedValue({ ...multiple, addresses: [ethernet] })
  await tick()
  expect(button('Create team')?.disabled).toBe(true)
  command.mockResolvedValue(multiple)
  await tick()
  expect(button('Create team')?.disabled).toBe(true)
})

it('requires a choice when a second adapter appears and preserves explicit choices on reorder', async () => {
  await mount()
  await fill(0, 'Studio')
  const wifi = '192.168.2.5'
  const multiple = {
    ...idle,
    addresses: [...idle.addresses, wifi],
    interfaceNames: { [wifi]: 'Wi-Fi' }
  }
  command.mockResolvedValue(multiple)
  await tick()
  expect(button('Create team')?.disabled).toBe(true)
  await act(async () => {
    element
      .querySelector('[aria-label="LAN address"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'w', bubbles: true }))
  })
  command.mockResolvedValue({ ...multiple, addresses: [wifi, ...idle.addresses] })
  await tick()
  await click('Create team')
  expect(command).toHaveBeenLastCalledWith({ type: 'host', name: 'Studio', address: wifi })
  command.mockResolvedValue({ ...multiple, interfaceNames: { [wifi]: 'Ethernet' } })
  await tick()
  expect(button('Create team')?.disabled).toBe(true)
})

it('does not move a single-address selection to a replacement network', async () => {
  await mount()
  await fill(0, 'Studio')
  expect(button('Create team')?.disabled).toBe(false)
  command.mockResolvedValue({ ...idle, addresses: ['192.168.56.2'] })
  await tick()
  expect(button('Create team')?.disabled).toBe(true)
})

it('binds creation to a LAN address, copies only a current invite and retires it on expiry', async () => {
  await mount()
  await fill(0, 'Developer team')
  command.mockResolvedValue(hosting)
  await click('Create team')
  expect(command).toHaveBeenLastCalledWith({
    type: 'host',
    name: 'Developer team',
    address: idle.addresses[0]
  })
  command.mockResolvedValueOnce({
    ...hosting,
    invitation: 'private-value',
    expiresAt: Date.now() + 1500
  })
  await click('Create invite')
  await tick()
  expect(element.textContent).not.toContain('private-value')
  await click('Copy invite')
  expect(writeClipboardText).toHaveBeenCalledWith('private-value')
  await tick(500)
  expect(button('Copy invite')).toBeUndefined()
})

it('passes a selected discovery result only with the complete invitation and shows the device ID', async () => {
  const found = {
    name: 'Studio',
    address: '192.168.1.9',
    port: 4400,
    teamId: 'team',
    hostKey: 'host'
  }
  await mount()
  command.mockResolvedValueOnce({ ...idle, discovered: [found] })
  await click('Scan LAN')
  await click('Studio')
  await tick()
  expect(button('Request to join')?.disabled).toBe(true)
  await fill(1, 'Desk')
  await fill(2, 'DCT1.abc')
  command.mockResolvedValueOnce({ ...idle, mode: 'joining', deviceId: 'my-device' })
  await click('Request to join')
  expect(command).toHaveBeenLastCalledWith({
    type: 'join',
    deviceName: 'Desk',
    invite: 'DCT1.abc',
    found
  })
  expect(element.textContent).toContain('my-device')
  expect(button('Mark started')).toBeUndefined()
  await click('Forget connection')
  expect(command).toHaveBeenLastCalledWith({ type: 'leave' })
})

it('names each pending device and targets the selected member ID', async () => {
  command.mockResolvedValue({
    ...hosting,
    pending: [{ name: 'Desk', id: 'pending-device' }],
    members: [{ name: 'Desk', id: 'other-device', role: 'member', online: false }]
  })
  await mount()
  expect(element.textContent).toContain('pending-device')
  await click('Approve')
  expect(command).toHaveBeenLastCalledWith({
    type: 'approve',
    id: 'pending-device',
    role: 'member'
  })
  await click('Remove')
  expect(command).toHaveBeenLastCalledWith({ type: 'remove', id: 'other-device' })
})

it('updates the exact existing member after keyboard role selection', async () => {
  command.mockResolvedValue({
    ...hosting,
    members: [{ name: 'Laptop', id: 'desk-id', role: 'member', online: true }]
  })
  await mount()
  expect(button('Change role')?.disabled).toBe(true)
  await act(async () => {
    element.querySelector('details')!.open = true
    element
      .querySelector('[aria-label="Role for desk-id"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
  })
  await click('Change role')
  expect(command).toHaveBeenLastCalledWith({ type: 'role', id: 'desk-id', role: 'reviewer' })
})

it('drops a stalled status snapshot and rejects its late response', async () => {
  command.mockResolvedValue(hosting)
  await mount()
  let release!: (result: LanState) => void
  command.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  command.mockResolvedValue({ ...idle, mode: 'disconnected' })
  await tick(6000)
  expect(element.textContent).not.toContain('shared-map')
  await act(async () => release(hosting))
  expect(element.textContent).not.toContain('shared-map')
  await tick()
  expect(button('Reconnect')).toBeDefined()
})

it('discards a superseded read, clears the map on errors and never renders disconnected snapshots', async () => {
  command.mockResolvedValue(hosting)
  await mount()
  let release!: (result: LanState) => void
  command.mockReturnValueOnce(
    new Promise((resolve) => {
      release = resolve
    })
  )
  await tick()
  command.mockResolvedValueOnce({ ...hosting, mode: 'disconnected' })
  await click('Pause network')
  expect(command).toHaveBeenLastCalledWith({ type: 'stop' })
  await act(async () => release(hosting))
  expect(element.textContent).not.toContain('shared-map')
  await click('Reconnect')
  expect(command).toHaveBeenLastCalledWith({ type: 'resume' })
  expect(element.textContent).toContain('shared-map')
  command.mockResolvedValueOnce({ ...hosting, error: 'denied' })
  await tick()
  expect(element.textContent).not.toContain('shared-map')
  expect(button('Mark started')).toBeUndefined()
  command.mockRejectedValueOnce(new Error('sensitive'))
  await tick()
  expect(element.textContent).not.toContain('sensitive')
  expect(element.textContent).not.toContain('shared-map')
})

it('limits manual progress and review actions to the current role and pending request', async () => {
  const member: LanState = { ...hosting, mode: 'connected', role: 'member' }
  command.mockResolvedValue(member)
  await mount()
  expect(button('Create invite')).toBeUndefined()
  expect(button('Request review')).toBeUndefined()
  await fill(0, 'A')
  await click('Mark started')
  expect(command).toHaveBeenLastCalledWith({ type: 'publish', action: 'task.started', taskId: 'A' })
  command.mockResolvedValue({ ...member, role: 'tech-lead' })
  await tick()
  await click('Request review')
  expect(command).toHaveBeenLastCalledWith({
    type: 'publish',
    action: 'review.requested',
    taskId: 'A'
  })
  const review = { taskId: 'A', reviewId: 'review-a' }
  command.mockResolvedValue({ ...member, role: 'reviewer', reviews: [review] })
  await tick()
  expect(button('Mark started')).toBeUndefined()
  expect(button('Request review')).toBeUndefined()
  await click('Complete review')
  expect(command).toHaveBeenLastCalledWith({
    type: 'publish',
    action: 'review.completed',
    ...review
  })
})

it('retires a Team draft and an outstanding status read even within the same repository', async () => {
  const render = () => act(async () => root.render(<ProjectMapDesktopPage />))
  await render()
  await selectMode('Team')
  await fill(2, 'one-use-invite')
  const pending = Promise.withResolvers<LanState>()
  command.mockReturnValueOnce(pending.promise)
  await tick()
  workspace.activeWorkspaceKey = 'another'
  await render()
  expect(button('Personal')?.getAttribute('aria-selected')).toBe('true')
  expect(element.querySelector('input[type="password"]')).toBeNull()
  await selectMode('Team')
  expect(element.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe('')
  await act(async () => pending.resolve(hosting))
  expect(element.textContent).not.toContain('shared-map')
  workspace.settings.activeRuntimeEnvironmentId = 'remote'
  await render()
  expect(button('Team')).toBeUndefined()
  await tick(2500)
  expect(command).toHaveBeenCalledTimes(3)
})

it('switches only on request and leaves the selected team paused until reconnect', async () => {
  const teamId = '709d1747-00ee-4303-a213-dfb06ee87b46'
  const paused = {
    mode: 'disconnected' as const,
    addresses: [],
    name: 'Studio',
    pausedTeamId: teamId
  }
  command.mockResolvedValue(paused)
  await mount()
  command.mockResolvedValue({ ...idle, projects: [{ name: 'Studio', teamId, hosting: true }] })
  await click('Save and switch')
  expect(command).toHaveBeenLastCalledWith({ type: 'park', teamId })
  command.mockResolvedValue(paused)
  await click('Studio')
  expect(command).toHaveBeenLastCalledWith({ type: 'select', teamId })
  await tick()
  expect(button('Reconnect')).toBeDefined()
  expect(command.mock.calls.flat().map((c) => c.type)).not.toContain('resume')
})

it.each(['dismiss', 'switch', 'ipc', 'preload'])(
  'keeps an interrupted publish warning scoped through replay and %s',
  async (mode) => {
    const member: LanState = { ...hosting, mode: 'connected', role: 'member' }
    const warning = 'Update outcome unknown'
    command.mockResolvedValue(member)
    await mount()
    await fill(0, 'sensitive-task')
    if (mode === 'preload') {
      command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'unavailable' })
    } else if (mode === 'ipc') {
      command.mockRejectedValueOnce(new Error('sensitive-error'))
    } else {
      command.mockResolvedValueOnce({
        mode: 'reconnecting',
        addresses: [],
        error: 'outcome_unknown'
      })
    }
    await click('Mark started')
    expect(element.textContent).toContain(warning)
    expect(element.textContent).not.toContain('Permission denied')
    expect(element.textContent).not.toContain('sensitive')
    command.mockResolvedValueOnce({ mode: 'reconnecting', addresses: [], error: 'network' })
    await tick()
    expect(element.textContent).toContain(warning)
    await tick(3000)
    expect(element.textContent).toContain(warning)
    expect(element.textContent).toContain('shared-map')
    expect(command.mock.calls.filter(([input]) => input.type === 'publish')).toHaveLength(1)
    if (mode === 'switch') {
      command.mockResolvedValueOnce({
        ...member,
        snapshot: { ...member.snapshot!, projectId: 'other' }
      })
    } else {
      await click('Dismiss warning')
    }
    await tick()
    expect(element.textContent).not.toContain(warning)
    await tick()
    expect(element.textContent).not.toContain(warning)
    expect(element.textContent).not.toContain('sensitive')
  }
)

it('keeps a confirmed publish refusal separate from an interrupted update', async () => {
  const member: LanState = { ...hosting, mode: 'connected', role: 'member' }
  command.mockResolvedValue(member)
  await mount()
  await fill(0, 'task')
  command.mockResolvedValueOnce({ ...member, error: 'denied' })
  await click('Mark completed')
  expect(element.textContent).toContain('Permission denied')
  expect(element.textContent).not.toContain('Update outcome unknown')
})

it('lets a disconnected team be paused and saved after reconnect fails', async () => {
  const teamId = '709d1747-00ee-4303-a213-dfb06ee87b46'
  command.mockResolvedValue({ mode: 'disconnected', addresses: [], error: 'network' })
  await mount()
  expect(button('Pause network')).toBeDefined()
  command.mockResolvedValue({
    mode: 'disconnected',
    name: 'A',
    addresses: [],
    pausedTeamId: teamId
  })
  await click('Pause network')
  expect(command).toHaveBeenLastCalledWith({ type: 'stop' })
  expect(button('Pause network')).toBeUndefined()
  command.mockResolvedValue({ ...idle, projects: [{ teamId, name: 'A', hosting: true }] })
  await click('Save and switch')
  expect(element.textContent).toContain('Saved teams')
  expect(command.mock.calls.some(([c]) => c.type === 'leave')).toBe(false)
})

it('shows the active team ID and binds destructive actions to the displayed team', async () => {
  const teamId = '709d1747-00ee-4303-a213-dfb06ee87b46'
  command.mockResolvedValue({ ...hosting, teamId })
  await mount()
  expect(element.textContent).toContain(teamId)
  command.mockResolvedValue({ mode: 'disconnected', addresses: [], teamId, pausedTeamId: teamId })
  await click('Pause network')
  expect(command).toHaveBeenLastCalledWith({ type: 'stop', teamId })
  await click('Forget connection')
  expect(command).toHaveBeenLastCalledWith({ type: 'leave', teamId })
})

it.each(['same', 'team', 'project', 'denied', 'pause', 'missing'])(
  'restores only the selected view after a transient interruption (%s)',
  async (change) => {
    const joined = { ...hosting, teamId: 'a', mode: 'connected', role: 'reviewer' } as const
    command.mockResolvedValue(joined)
    await mount()
    await selectMode('Progress')
    expect(button('Progress')?.getAttribute('aria-selected')).toBe('true')
    command.mockResolvedValueOnce({
      mode: change === 'denied' || change === 'pause' ? 'disconnected' : 'reconnecting',
      error: change === 'denied' ? 'denied' : change === 'pause' ? undefined : 'network',
      teamId: change === 'missing' ? undefined : 'a',
      addresses: []
    })
    await tick()
    expect(button('Progress')).toBeUndefined()
    expect(element.textContent).not.toContain('shared-map')
    command.mockResolvedValue({
      ...joined,
      teamId: change === 'team' ? 'b' : 'a',
      snapshot: change === 'project' ? { ...joined.snapshot!, projectId: 'other' } : joined.snapshot
    })
    await tick()
    expect(
      button(change === 'same' ? 'Progress' : 'Task evidence')?.getAttribute('aria-selected')
    ).toBe('true')
  }
)

it('keeps the idle join and create drafts mounted but disabled when a poll is busy', async () => {
  await mount()
  await fill(0, 'Studio')
  const original = element.querySelector('input')
  command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'busy' })
  await tick()
  expect(element.textContent).toContain('Join a team')
  expect(element.querySelector('input')).toBe(original)
  expect(element.querySelector('fieldset')?.disabled).toBe(true)
  expect(element.textContent).not.toContain('192.168.1.8')
  await tick()
  expect(element.querySelector('input')?.value).toBe('Studio')
  expect(element.querySelector('fieldset')?.disabled).toBe(false)
  command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'unavailable' })
  await tick()
  expect(element.querySelector('input')).toBeNull()
  await tick()
  expect(element.querySelector('input')?.value).toBe('')
})

it('does not open the setup form during initial restore or expose an old map on busy', async () => {
  command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'busy' })
  await mount()
  expect(button('Scan LAN')).toBeUndefined()
  command.mockResolvedValueOnce(hosting)
  await tick()
  expect(element.textContent).toContain('shared-map')
  command.mockResolvedValueOnce({ mode: 'idle', addresses: [], error: 'busy' })
  await tick()
  expect(element.textContent).not.toContain('shared-map')
  expect(button('Scan LAN')).toBeUndefined()
})

it('keeps polling without committing identical idle status and still refreshes saved teams', async () => {
  const commits = vi.fn()
  const saved = { name: 'Saved studio', teamId: 'team-a', hosting: false }
  command.mockImplementation(async () => ({
    ...idle,
    addresses: [...idle.addresses],
    interfaceNames: { [idle.addresses[0]]: 'Wi-Fi' },
    projects: [{ ...saved }]
  }))
  await act(async () =>
    root.render(
      <Profiler id="team" onRender={commits}>
        <LanTeamPage api={{ command }} />
      </Profiler>
    )
  )
  expect(button('Saved studio')).toBeDefined()
  commits.mockClear()
  for (let i = 0; i < 6; i++) {
    await tick()
  }
  expect(command).toHaveBeenCalledTimes(7)
  expect(commits).not.toHaveBeenCalled()
  command.mockResolvedValueOnce({
    ...idle,
    interfaceNames: { [idle.addresses[0]]: 'Wi-Fi' },
    projects: [{ ...saved, name: 'New studio' }]
  })
  await tick()
  expect(button('Saved studio')).toBeUndefined()
  expect(button('New studio')).toBeDefined()
  await tick()
  expect(button('Saved studio')).toBeDefined()
  command.mockResolvedValueOnce(idle)
  await tick()
  expect(button('Saved studio')).toBeUndefined()
})

it.each(['address', 'name'])(
  'retires discoveries if the local interface %s changes',
  async (change) => {
    const offer = {
      name: 'Previous studio',
      address: '192.168.1.9',
      port: 4400,
      teamId: 'team',
      hostKey: 'key'
    }
    const ready = { ...idle, interfaceNames: { [idle.addresses[0]]: 'Wi-Fi' } }
    command.mockResolvedValue(ready)
    await mount()
    command.mockResolvedValueOnce({ ...ready, discovered: [offer] })
    await click('Scan LAN')
    await click(offer.name)
    await fill(1, 'Desk')
    await fill(2, 'DCT1.invite')
    await tick()
    expect(button(offer.name)).toBeDefined()
    const ip = change === 'address' ? '192.168.2.5' : idle.addresses[0]
    command.mockResolvedValue({
      ...idle,
      addresses: [ip],
      interfaceNames: { [ip]: change === 'name' ? 'Ethernet' : 'Wi-Fi' }
    })
    await tick()
    expect(button(offer.name)).toBeUndefined()
    expect(button('Request to join')?.disabled).toBe(true)
    expect(element.textContent).toContain('Scan again')
    expect(button('Scan LAN')).toBeDefined()
  }
)

it('keeps an uncertain release visible after reconnect without retrying it', async () => {
  const deviceId = 'a'.repeat(24)
  const member: LanState = {
    ...hosting,
    teamId: crypto.randomUUID(),
    role: 'member',
    mode: 'connected',
    deviceId,
    collaboration: {
      peers: [],
      activity: [],
      inbox: [],
      sessionId: crypto.randomUUID(),
      ownership: { revision: 1, assignments: [{ taskId: 'UI', deviceId, revision: 1 }] }
    },
    snapshot: {
      ...hosting.snapshot!,
      tasks: [
        {
          taskId: 'UI',
          projectId: 'shared-map',
          evidenceRefs: [],
          lifecycle: 'started',
          taskNodeId: 'ui-task',
          changedFiles: [],
          runs: [],
          testResults: { passed: 0, failed: 0, skipped: 0 },
          reviews: { requested: 0, completed: 0 },
          observedSignals: { failedTest: false, failedRun: false, reviewRequested: false },
          lastObservedAt: '2026-12-17T00:00:00Z'
        }
      ]
    }
  }
  command.mockResolvedValue(member)
  await mount()
  command.mockResolvedValueOnce({ mode: 'reconnecting', addresses: [], error: 'outcome_unknown' })
  await click('Release task')
  await tick(3000)
  expect(element.textContent).toContain('Update outcome unknown')
  expect(command.mock.calls.filter(([input]) => input.type === 'setOwner')).toHaveLength(1)
  await click('Dismiss warning')
  expect(element.textContent).not.toContain('Update outcome unknown')
})
