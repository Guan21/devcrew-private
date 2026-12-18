// @vitest-environment happy-dom
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { safeStorage } from 'electron'
import type { LanTeamApi } from '../../../../shared/lan-team'
import ProjectMapDesktopPage from '../../app-shell/ProjectMapDesktopPage'
import { LanTeamPage } from './LanTeamPage'

vi.mock('../../../../main/lan-team/network', () => ({
  listLanAddresses: () => ['127.0.0.1'],
  listLanOptions: () => ({ addresses: ['127.0.0.1'] }),
  isOnLan: (address: string) => address === '127.0.0.1',
  advertiseTeam: async () => {},
  discoverTeams: async () => []
}))
vi.mock('../../../../shared/remote-pairing-address', () => ({
  classifyRemotePairingHostname: (address: string) => (address === '127.0.0.1' ? 'lan' : 'public')
}))

vi.mock('./WorkspaceObservations', () => ({ WorkspaceObservations: () => null }))

type Storage = Pick<typeof safeStorage, 'encryptString' | 'decryptString' | 'isEncryptionAvailable'>
async function profile(directory: string, secrets = new Map<string, string>()) {
  // Keep Node-only modules outside the renderer TypeScript project.
  const { createLanController } = await vi.importActual<{
    createLanController: (
      path: string,
      storage: Storage
    ) => LanTeamApi & { close(): Promise<void>; restore(): Promise<void> }
  }>('../../../../main/lan-team/controller')
  // Only opaque handles reach disk in place of Electron safeStorage.
  return createLanController(directory, {
    isEncryptionAvailable: () => true,
    encryptString(plain) {
      const id = randomUUID()
      secrets.set(id, plain)
      return Buffer.from(id)
    },
    decryptString(bytes) {
      return secrets.get(bytes.toString())!
    }
  })
}

function tab(name: string) {
  fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
}

it('reflects host and member updates across the live Team map and preserves journal evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'team-map-'))
  const host = await profile(join(root, 'host'))
  const member = await profile(join(root, 'member'))
  const timeout = { timeout: 6500 }
  const taskId = 'Team-map-42'
  try {
    const team = await host.command({ type: 'host', address: '127.0.0.1', name: 'Studio' })
    expect(team.mode).toBe('hosting')
    const { invitation } = await host.command({ type: 'invite' })
    const pending = await member.command({
      type: 'join',
      deviceName: 'Laptop',
      invite: invitation!
    })
    expect(pending.mode).toBe('joining')
    await vi.waitFor(async () => {
      const state = await host.command({ type: 'status' })
      expect(state.pending).toMatchObject([{ id: pending.deviceId }])
    }, timeout)
    const approved = await host.command({ type: 'approve', id: pending.deviceId!, role: 'member' })
    expect(approved.error).toBeUndefined()
    await vi.waitFor(async () => {
      expect(await member.command({ type: 'status' })).toMatchObject({
        mode: 'connected',
        role: 'member'
      })
    }, timeout)

    render(<LanTeamPage api={member} />)
    await screen.findByRole('tab', { name: 'Activity' }, timeout)
    expect(screen.queryByRole('tab', { name: 'Architecture' })).toBeNull()
    tab('Activity')
    expect(screen.getByText('No tasks recorded for this project.')).toBeTruthy()
    const started = await host.command({ type: 'publish', taskId, action: 'task.started' })
    expect(started.error).toBeUndefined()
    await screen.findByRole('button', { name: taskId }, timeout)
    expect(screen.getByText('Started (observed)')).toBeTruthy()
    tab('Progress')
    expect(screen.getByText('0 / 1')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Task ID'), { target: { value: taskId } })
    fireEvent.click(screen.getByRole('button', { name: 'Mark completed' }))
    await screen.findByText('1 / 1', {}, timeout)
    const state = await host.command({ type: 'status' })
    expect(state.snapshot?.tasks).toMatchObject([{ taskId, lifecycle: 'completed' }])
    const refs = state.snapshot!.tasks[0].evidenceRefs
    expect(refs).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: taskId }))
    expect(screen.getByRole('tab', { name: 'Task evidence' }).getAttribute('aria-selected')).toBe(
      'true'
    )
    const evidence = within(screen.getByRole('tabpanel', { name: 'Task evidence' }))
    expect(evidence.getByRole('heading', { name: taskId })).toBeTruthy()
    expect(evidence.getByText('Task lifecycle: Completed (observed)')).toBeTruthy()
    const history = within(evidence.getByRole('region', { name: 'Recent team activity' }))
    const entries = history.getAllByRole('listitem')
    expect(entries).toHaveLength(2)
    expect(within(entries[0]).getByText('Task completed')).toBeTruthy()
    expect(within(entries[0]).getByText(pending.deviceId!)).toBeTruthy()
    expect(within(entries[1]).getByText('Task started')).toBeTruthy()
    expect(within(entries[1]).getByText(team.deviceId!)).toBeTruthy()
    for (const ref of refs) {
      expect(evidence.getByText(ref)).toBeTruthy()
    }
  } finally {
    cleanup()
    await member.close()
    await host.close()
    await rm(root, { recursive: true, force: true })
  }
})

it('keeps Team selected through A/B/A recovery and clears the map when the host revokes membership', async () => {
  const root = await mkdtemp(join(tmpdir(), 'team-switch-map-'))
  const secrets = new Map<string, string>()
  const host = await profile(join(root, 'host'))
  const memberDir = join(root, 'reviewer')
  let member = await profile(memberDir, secrets)
  const timeout = { timeout: 14000 }
  const openTeam = () => {
    vi.stubGlobal('api', { projectSource: { lanTeam: member } })
    render(<ProjectMapDesktopPage />)
    expect(screen.getByRole('tab', { name: 'Personal' }).getAttribute('aria-selected')).toBe('true')
    tab('Team')
  }
  const waitRole = () =>
    vi.waitFor(async () => {
      expect(await member.command({ type: 'status' })).toMatchObject({
        mode: 'connected',
        role: 'reviewer'
      })
    }, timeout)
  try {
    const create = { type: 'host', address: '127.0.0.1', name: 'Team A' } as const
    const a = await host.command(create)
    const invite = await host.command({ type: 'invite' })
    const who = await member.command({
      type: 'join',
      deviceName: 'Reviewer',
      invite: invite.invitation!
    })
    expect(who.deviceId).toBeDefined()
    await vi.waitFor(
      async () =>
        expect((await host.command({ type: 'status' })).pending?.[0].id).toBe(who.deviceId),
      timeout
    )
    await host.command({ type: 'approve', id: who.deviceId!, role: 'reviewer' })
    await waitRole()
    for (const taskId of ['one', 'two']) {
      expect(
        (await host.command({ type: 'publish', taskId, action: 'task.started' })).error
      ).toBeUndefined()
    }
    const request = await host.command({
      type: 'publish',
      taskId: 'one',
      action: 'review.requested'
    })
    await vi.waitFor(
      async () => expect((await member.command({ type: 'status' })).reviews).toHaveLength(1),
      timeout
    )
    openTeam()
    const view = await screen.findByRole('button', { name: 'View evidence for one' }, timeout)
    fireEvent.click(view)
    const preview = within(screen.getByRole('region', { name: 'Evidence for one' }))
    expect(preview.getByText('Review requested')).toBeTruthy()
    expect(preview.getByText(request.reviews![0].reviewId)).toBeTruthy()
    const unrelated = request.snapshot!.tasks.find((t) => t.taskId === 'two')!.evidenceRefs[0]
    expect(preview.queryByText(unrelated)).toBeNull()
    expect((await host.command({ type: 'status' })).reviews).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Complete review' }))
    await screen.findByText('No pending reviews', {}, timeout)
    expect(screen.queryByRole('region', { name: 'Evidence for one' })).toBeNull()
    await screen.findByRole('tab', { name: 'Progress' }, timeout)
    tab('Progress')
    await screen.findByText('0 / 2', {}, timeout)
    cleanup()
    await member.close()
    member = await profile(memberDir, secrets)
    await member.restore()
    await waitRole()
    openTeam()
    await screen.findByRole('tab', { name: 'Activity' }, timeout)
    tab('Progress')
    await screen.findByText('0 / 2', {}, timeout)
    await host.command({ type: 'stop', teamId: a.teamId })
    await screen.findByText('Reconnecting…', {}, timeout)
    expect(screen.queryByRole('tab', { name: 'Activity' })).toBeNull()
    await host.command({ type: 'park', teamId: a.teamId! })
    const b = await host.command({ ...create, name: 'Team B' })
    expect(b.members).toEqual([])
    expect(b.snapshot?.tasks).toEqual([])
    await host.command({ type: 'stop', teamId: b.teamId })
    await host.command({ type: 'park', teamId: b.teamId! })
    const selected = await host.command({ type: 'select', teamId: a.teamId! })
    expect(selected.snapshot).toBeUndefined()
    expect((await member.command({ type: 'status' })).snapshot).toBeUndefined()
    await host.command({ type: 'resume', teamId: a.teamId })
    await waitRole()
    const completed = await host.command({
      type: 'publish',
      taskId: 'two',
      action: 'task.completed'
    })
    await screen.findByRole('tab', { name: 'Progress' }, timeout)
    const panel = within(screen.getByRole('tabpanel', { name: 'Team' }))
    expect(panel.getByRole('tab', { name: 'Progress' }).getAttribute('aria-selected')).toBe('true')
    await panel.findByText('1 / 2', {}, timeout)
    fireEvent.click(panel.getByRole('button', { name: 'two' }))
    const refs = completed.snapshot!.tasks.find((row) => row.taskId === 'two')!.evidenceRefs
    expect(refs).toHaveLength(2)
    for (const ref of refs) {
      expect(panel.getByText(ref)).toBeTruthy()
    }
    await host.command({ type: 'remove', id: who.deviceId! })
    await panel.findByRole('button', { name: 'Reconnect' }, timeout)
    expect(panel.queryByRole('tab', { name: 'Progress' })).toBeNull()
    expect(panel.queryByRole('region', { name: 'Recent team activity' })).toBeNull()
    expect(
      (await member.command({ type: 'publish', taskId: 'blocked', action: 'task.started' })).error
    ).toBe('denied')
    await member.command({ type: 'resume', teamId: a.teamId })
    await vi.waitFor(
      async () =>
        expect(await member.command({ type: 'status' })).toMatchObject({
          mode: 'disconnected',
          error: 'denied'
        }),
      timeout
    )
    expect((await host.command({ type: 'status' })).snapshot).toEqual(completed.snapshot)
  } finally {
    cleanup()
    vi.unstubAllGlobals()
    await member.close()
    await host.close()
    await rm(root, { recursive: true, force: true })
  }
}, 60000)
