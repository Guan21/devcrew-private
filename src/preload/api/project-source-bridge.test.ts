import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PROJECT_SOURCE_REFRESH_CHANNEL,
  PROJECT_SOURCE_REGISTER_CHANNEL
} from '../../shared/github/project-source-ipc-contract'

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(async () => ({ status: 'disabled' })),
  buildProfile: vi.fn(() => 'default')
}))
vi.mock('electron', () => ({
  ipcRenderer: { invoke: mocks.invoke }
}))
vi.mock('../../shared/corporate-build-profile', () => ({
  getOrcaBuildProfile: mocks.buildProfile
}))
import { projectSourceApi } from './project-source-bridge'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.buildProfile.mockReturnValue('default')
})

describe('G2-B5a project source preload intent', () => {
  it('passes no renderer-supplied identifiers, revision, SHA, token or query', async () => {
    await projectSourceApi.registerSelected()
    await projectSourceApi.refreshSelected()
    expect(mocks.invoke).toHaveBeenNthCalledWith(1, PROJECT_SOURCE_REGISTER_CHANNEL)
    expect(mocks.invoke).toHaveBeenNthCalledWith(2, PROJECT_SOURCE_REFRESH_CHANNEL)
  })

  it('does not even send an intent from a Corporate build', async () => {
    mocks.buildProfile.mockReturnValue('corporate')
    expect(await projectSourceApi.registerSelected()).toEqual({ status: 'disabled' })
    expect(await projectSourceApi.refreshSelected()).toEqual({ status: 'disabled' })
    expect(mocks.invoke).not.toHaveBeenCalled()
  })
})

describe('LAN team preload', () => {
  async function readBridge(protocol = 'file:', child = false) {
    vi.resetModules()
    const frame = { location: { protocol } }
    vi.stubGlobal('window', Object.assign(frame, { top: child ? {} : frame }))
    try {
      return (await import('./project-source-bridge')).projectSourceApi.lanTeam
    } finally {
      vi.unstubAllGlobals()
    }
  }
  it('omits the bridge on Corporate, development pages and subframes', async () => {
    expect(await readBridge('http:')).toBeUndefined()
    expect(await readBridge('file:', true)).toBeUndefined()
    mocks.buildProfile.mockReturnValue('corporate')
    expect(await readBridge()).toBeUndefined()
    expect(mocks.invoke).not.toHaveBeenCalled()
  })

  it('provides just one command and suppresses raw handler errors', async () => {
    const api = await readBridge()
    expect(Object.keys(api!)).toEqual(['command'])
    mocks.invoke.mockRejectedValueOnce(new Error('private detail'))
    const command = { type: 'status' } as const
    const unavailable = { mode: 'idle', addresses: [], error: 'unavailable' }
    expect(await api!.command(command)).toEqual(unavailable)
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith('devCrew:lanTeam:command', command)
    mocks.buildProfile.mockReturnValue('corporate')
    expect(await api!.command(command)).toEqual(unavailable)
    expect(mocks.invoke).toHaveBeenCalledOnce()
  })
})
