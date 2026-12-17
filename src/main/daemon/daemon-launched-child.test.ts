import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { launchDaemonChild } from './daemon-launched-child'

const fork = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ fork }))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getVersion: () => 'test' })
}))
vi.mock('./daemon-launch-paths', () => ({ daemonLogArgs: () => [] }))
vi.mock('./daemon-spawner', () => ({ unlinkOwnedDaemonPidFile: vi.fn() }))
vi.mock('./daemon-endpoint-ownership', () => ({ DAEMON_EXIT_ENDPOINT_OCCUPIED: 3 }))
vi.mock('./daemon-ready-identity', () => ({
  parseDaemonReadyIdentity: () => ({ startedAtMs: 17 })
}))

afterEach(() => {
  vi.unstubAllGlobals()
  fork.mockReset()
})

it.each([
  ['win32', true, false],
  ['win32', false, true],
  ['linux', false, true],
  ['darwin', false, true]
] as const)(
  'keeps desktop crash handling independent of a relocated terminal on %s (relocated=%s)',
  async (platform, relocated, inherit) => {
    const env = {
      CHROME_CRASHPAD_PIPE_NAME: 'desktop-only',
      Chrome_Crashpad_Pipe_Name: 'alias',
      KEEP_THIS: 'yes'
    }
    vi.stubGlobal(
      'process',
      Object.create(process, { platform: { value: platform }, env: { value: env } })
    )
    const child = Object.assign(new EventEmitter(), {
      pid: 99999,
      disconnect: vi.fn(),
      unref: vi.fn()
    })
    fork.mockReturnValue(child)
    const pending = launchDaemonChild({
      entryPath: 'original',
      forkEntryPath: relocated ? 'mirror-entry' : 'original',
      relocatedExecPath: relocated ? 'mirror-exe' : undefined,
      userDataPath: 'local-profile',
      socketPath: 'socket',
      tokenPath: 'token',
      pidPath: 'pid',
      launchNonce: 'nonce',
      macosLoginSessionWatch: false
    })
    child.emit('message', { type: 'ready', startedAtMs: 17 })
    const { identity } = await pending
    expect(identity).toMatchObject({ pid: 99999, launchNonce: 'nonce' })
    expect(fork).toHaveBeenCalledOnce()
    const options = fork.mock.calls[0][2]
    expect(options.execPath).toBe(relocated ? 'mirror-exe' : undefined)
    expect(options.detached).toBe(true)
    expect(options.env).toEqual({
      ...(inherit ? env : { KEEP_THIS: 'yes' }),
      ORCA_USER_DATA_PATH: 'local-profile',
      ELECTRON_RUN_AS_NODE: '1'
    })
    expect(env.CHROME_CRASHPAD_PIPE_NAME).toBe('desktop-only')
    expect(env.Chrome_Crashpad_Pipe_Name).toBe('alias')
    expect(child.disconnect).toHaveBeenCalledOnce()
    expect(child.unref).toHaveBeenCalledOnce()
  }
)
