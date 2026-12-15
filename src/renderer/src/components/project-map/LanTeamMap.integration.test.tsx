// @vitest-environment happy-dom
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { safeStorage } from 'electron'
import type { LanTeamApi } from '../../../../shared/lan-team'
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
async function profile(directory: string) {
  // Keep Node-only modules outside the renderer TypeScript project.
  const { createLanController } = await vi.importActual<{
    createLanController: (path: string, storage: Storage) => LanTeamApi & { close(): Promise<void> }
  }>('../../../../main/lan-team/controller')
  // Only opaque handles reach disk in place of Electron safeStorage.
  const secrets = new Map<string, string>()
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
