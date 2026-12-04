import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as MacosTccLoginShell from './macos-tcc-login-shell'

const {
  existsSyncMock,
  statSyncMock,
  accessSyncMock,
  mkdirSyncMock,
  writeFileSyncMock,
  spawnMock,
  prepareMacosTccLoginShellMock,
  resolveAgentForegroundProcessMock,
  readWindowsPtyJobProcessIdsMock,
  killWithDescendantSweepMock,
  terminatePtyJobMock,
  isWslAvailableAsyncMock,
  wslUncDirectoryExistsMock,
  createShellPromptReadinessProbeMock
} = vi.hoisted(() => ({
  existsSyncMock: vi.fn(),
  statSyncMock: vi.fn(),
  accessSyncMock: vi.fn(),
  mkdirSyncMock: vi.fn(),
  writeFileSyncMock: vi.fn(),
  spawnMock: vi.fn(),
  prepareMacosTccLoginShellMock: vi.fn(),
  resolveAgentForegroundProcessMock: vi.fn(),
  readWindowsPtyJobProcessIdsMock: vi.fn(),
  killWithDescendantSweepMock: vi.fn(),
  terminatePtyJobMock: vi.fn(),
  isWslAvailableAsyncMock: vi.fn(),
  wslUncDirectoryExistsMock: vi.fn(),
  createShellPromptReadinessProbeMock: vi.fn()
}))

vi.mock('fs', () => ({
  existsSync: existsSyncMock,
  statSync: statSyncMock,
  accessSync: accessSyncMock,
  mkdirSync: mkdirSyncMock,
  writeFileSync: writeFileSyncMock,
  chmodSync: vi.fn(),
  renameSync: vi.fn(),
  rmSync: vi.fn(),
  constants: { X_OK: 1 }
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/orca-user-data')
  }
}))

vi.mock('node-pty', () => ({
  spawn: spawnMock
}))

vi.mock('./macos-tcc-login-shell', async (importOriginal) => ({
  ...(await importOriginal<typeof MacosTccLoginShell>()),
  prepareMacosTccLoginShell: prepareMacosTccLoginShellMock
}))

vi.mock('../pty-descendant-termination', () => ({
  killWithDescendantSweep: killWithDescendantSweepMock
}))

vi.mock('../pty/posix-pty-process-groups', () => ({
  forceKillPosixPtyProcessGroups: (_pid: number, fallback: () => void) => fallback()
}))

vi.mock('../windows/windows-pty-job', () => ({
  terminatePtyJob: terminatePtyJobMock
}))

// Resolve PowerShell family names to deterministic absolute paths (the fs mock
// above otherwise makes every probe miss). The real resolver — which skips the
// Store App Execution Alias stub — is covered in
// windows-powershell-executable.test.ts.
const WINDOWS_POWERSHELL_ABS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
const PWSH7_ABS = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
const CMD_ABS = 'C:\\Windows\\System32\\cmd.exe'
vi.mock('./windows-powershell-executable', () => ({
  resolveWindowsPowerShellExecutablePath: (family: 'pwsh.exe' | 'powershell.exe') =>
    family === 'pwsh.exe' ? PWSH7_ABS : WINDOWS_POWERSHELL_ABS,
  resolveWindowsPowerShellSpawnChain: (family: 'pwsh.exe' | 'powershell.exe') =>
    family === 'pwsh.exe'
      ? [PWSH7_ABS, WINDOWS_POWERSHELL_ABS, CMD_ABS]
      : [WINDOWS_POWERSHELL_ABS, CMD_ABS],
  getWindowsCmdPath: () => CMD_ABS
}))

vi.mock('./agent-foreground-process', () => ({
  resolveAgentForegroundProcessWithAvailability: (...args: unknown[]) =>
    resolveAgentForegroundProcessMock(...args)
}))

vi.mock('./windows-pty-job-membership', () => ({
  readWindowsPtyJobProcessIds: (...args: unknown[]) => readWindowsPtyJobProcessIdsMock(...args),
  isWindowsPtyJobReadable: () => true
}))

vi.mock('../wsl', () => ({
  parseWslPath: (path: string) => {
    const match = path.match(/^\\\\wsl\.localhost\\([^\\]+)(.*)$/)
    if (!match) {
      return null
    }
    return {
      distro: match[1],
      linuxPath: (match[2] || '').replace(/\\/g, '/') || '/'
    }
  },
  toLinuxPath: (path: string) => path.replace(/^C:\\/i, '/mnt/c/').replace(/\\/g, '/'),
  toWindowsWslPath: (path: string, distro: string) =>
    `\\\\wsl.localhost\\${distro}${path.replace(/\//g, '\\')}`,
  getDefaultWslDistro: () => 'Ubuntu',
  isWslAvailableAsync: () => isWslAvailableAsyncMock(),
  // Why: WSL worktree validation now asks the distro; these tests use WSL UNC
  // cwds that are meant to exist, so report them present without spawning wsl.exe.
  wslUncDirectoryExists: (...args: unknown[]) => wslUncDirectoryExistsMock(...args)
}))

vi.mock('../shell-prompt-readiness-probe', () => ({
  createShellPromptReadinessProbe: createShellPromptReadinessProbeMock
}))

import { LocalPtyProvider } from './local-pty-provider'
import * as localState from './local-pty-provider-state'
import {
  applyLocalPtyProviderMockDefaults,
  createLocalPtyMockProcess,
  installLocalPtyProviderEnvSandbox,
  type LocalPtyMockProcess
} from './local-pty-provider-test-harness'

describe('LocalPtyProvider', () => {
  let provider: LocalPtyProvider
  let mockProc: LocalPtyMockProcess
  let exitCb: ((info: { exitCode: number }) => void) | undefined

  installLocalPtyProviderEnvSandbox()

  beforeEach(() => {
    terminatePtyJobMock.mockReset()
    applyLocalPtyProviderMockDefaults({
      existsSyncMock,
      statSyncMock,
      accessSyncMock,
      mkdirSyncMock,
      writeFileSyncMock,
      prepareMacosTccLoginShellMock,
      resolveAgentForegroundProcessMock,
      readWindowsPtyJobProcessIdsMock,
      killWithDescendantSweepMock,
      isWslAvailableAsyncMock,
      wslUncDirectoryExistsMock,
      createShellPromptReadinessProbeMock
    })

    exitCb = undefined
    mockProc = createLocalPtyMockProcess({
      get: () => exitCb,
      set: (cb) => {
        exitCb = cb
      }
    })
    spawnMock.mockReturnValue(mockProc)

    provider = new LocalPtyProvider()
  })

  describe('spawn', () => {
    it('returns a unique PTY id', async () => {
      const result = await provider.spawn({ cols: 80, rows: 24 })
      expect(result.id).toBeTruthy()
      expect(typeof result.id).toBe('string')
    })

    it('reattaches to an existing caller-supplied session id without spawning', async () => {
      const first = await provider.spawn({ cols: 80, rows: 24, sessionId: 'serve-session-1' })
      spawnMock.mockClear()

      const second = await provider.spawn({ cols: 120, rows: 40, sessionId: first.id })

      expect(second).toEqual({
        id: 'serve-session-1',
        incarnationId: first.incarnationId,
        pid: 12345,
        isReattach: true,
        // Why published: this attach really moved the PTY, unlike daemon/relay attach, so main
        // must record 120x40 rather than preserving the size it held for the session.
        attachedGrid: { cols: 120, rows: 40 }
      })
      expect(mockProc.resize).toHaveBeenCalledWith(120, 40)
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('attaches only to an existing stable session', async () => {
      await provider.spawn({ cols: 80, rows: 24, sessionId: 'stable-pane-session' })
      spawnMock.mockClear()

      const result = await provider.spawn({
        cols: 120,
        rows: 40,
        sessionId: 'stable-pane-session',
        attachOnly: true
      })

      expect(result).toMatchObject({ id: 'stable-pane-session', isReattach: true })
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('does not create when an attach-only stable session is absent', async () => {
      await expect(
        provider.spawn({
          cols: 80,
          rows: 24,
          sessionId: 'missing-stable-pane-session',
          attachOnly: true
        })
      ).rejects.toThrow('Session not found: missing-stable-pane-session')
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('attaches only to an existing numeric provider session', async () => {
      const first = await provider.spawn({ cols: 80, rows: 24 })
      spawnMock.mockClear()

      const result = await provider.spawn({
        cols: 120,
        rows: 40,
        sessionId: first.id,
        attachOnly: true
      })

      expect(result).toMatchObject({
        id: first.id,
        incarnationId: first.incarnationId,
        isReattach: true
      })
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('does not create when a numeric attach-only provider session is absent', async () => {
      await expect(
        provider.spawn({ cols: 80, rows: 24, sessionId: '404', attachOnly: true })
      ).rejects.toThrow('Session not found: 404')
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('keeps a native UNC session native on a conflicting WSL reattach', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const first = await provider.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'native-session',
        cwd: '\\\\server\\share\\repo',
        shellOverride: 'powershell.exe'
      })
      spawnMock.mockClear()

      const second = await provider.spawn({
        cols: 120,
        rows: 40,
        sessionId: first.id,
        shellOverride: 'wsl.exe',
        terminalWindowsWslDistro: 'Ubuntu'
      })

      expect(first.wslDistro).toBeNull()
      expect(second.wslDistro).toBeNull()
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('keeps the first WSL distro on a conflicting distro reattach', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const first = await provider.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'wsl-session',
        cwd: '\\\\wsl.localhost\\Ubuntu\\home\\jin\\repo'
      })
      spawnMock.mockClear()

      const second = await provider.spawn({
        cols: 120,
        rows: 40,
        sessionId: first.id,
        shellOverride: 'wsl.exe',
        terminalWindowsWslDistro: 'Debian'
      })

      expect(first.wslDistro).toBe('Ubuntu')
      expect(second.wslDistro).toBe('Ubuntu')
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('does not reattach numeric caller session ids that can collide after restart', async () => {
      const first = await provider.spawn({ cols: 80, rows: 24 })
      spawnMock.mockClear()

      const second = await provider.spawn({ cols: 120, rows: 40, sessionId: first.id })

      expect(second.id).not.toBe(first.id)
      expect(second.isReattach).toBeUndefined()
      expect(spawnMock).toHaveBeenCalledOnce()
    })

    it('does not spawn after shutdown cancels a pending stable session id', async () => {
      let finishPreparation!: () => void
      spawnMock.mockClear()
      prepareMacosTccLoginShellMock.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishPreparation = resolve
          })
      )

      const spawn = provider.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'pending-local-session'
      })
      const canceledSpawn = expect(spawn).rejects.toThrow(
        'PTY spawn canceled: pending-local-session'
      )
      await vi.waitFor(() => expect(prepareMacosTccLoginShellMock).toHaveBeenCalledOnce())

      await provider.shutdown('pending-local-session', { immediate: true })
      finishPreparation()
      await canceledSpawn
      expect(spawnMock).not.toHaveBeenCalled()

      await expect(
        provider.spawn({ cols: 80, rows: 24, sessionId: 'pending-local-session' })
      ).resolves.toMatchObject({ id: 'pending-local-session' })
      expect(spawnMock).toHaveBeenCalledOnce()
    })

    it('cancels an immediate stable-session shutdown before any PTY is spawned', async () => {
      spawnMock.mockClear()

      const spawn = provider.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'immediate-shutdown-session'
      })
      await provider.shutdown('immediate-shutdown-session', { immediate: true })

      await expect(spawn).rejects.toThrow('PTY spawn canceled: immediate-shutdown-session')
      expect(spawnMock).not.toHaveBeenCalled()
    })

    // Why (#16441): the Codex hook install and trust grant moved into
    // buildSpawnEnv, so the env build is now the long await before node-pty
    // exists — shutdown must be able to cancel the session id during it.
    it('does not spawn after shutdown cancels a pending spawn during the env build', async () => {
      spawnMock.mockClear()
      let finishEnvBuild!: (env: Record<string, string>) => void
      const buildSpawnEnv = vi.fn(
        (_id: string, baseEnv: Record<string, string>) =>
          new Promise<Record<string, string>>((resolve) => {
            finishEnvBuild = () => resolve(baseEnv)
          })
      )
      const envProvider = new LocalPtyProvider({ buildSpawnEnv })

      const spawn = envProvider.spawn({ cols: 80, rows: 24, sessionId: 'env-build-session' })
      const canceledSpawn = expect(spawn).rejects.toThrow('PTY spawn canceled: env-build-session')
      await vi.waitFor(() => expect(buildSpawnEnv).toHaveBeenCalledOnce())

      await envProvider.shutdown('env-build-session', { immediate: true })
      finishEnvBuild({})
      await canceledSpawn
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('registers post-build preflight before a nested-microtask shutdown', async () => {
      spawnMock.mockClear()
      let finishEnvBuild!: () => void
      const envProvider = new LocalPtyProvider({
        buildSpawnEnv: (_id, baseEnv) =>
          new Promise<Record<string, string>>((resolve) => {
            finishEnvBuild = () => resolve(baseEnv)
          })
      })
      const spawn = envProvider.spawn({
        cols: 80,
        rows: 24,
        sessionId: 'resolved-env-build-session'
      })
      const canceledSpawn = expect(spawn).rejects.toThrow(
        'PTY spawn canceled: resolved-env-build-session'
      )
      await vi.waitFor(() => expect(finishEnvBuild).toBeTypeOf('function'))

      finishEnvBuild()
      const shutdown = new Promise<void>((resolve, reject) => {
        queueMicrotask(() => {
          queueMicrotask(() => {
            envProvider
              .shutdown('resolved-env-build-session', { immediate: true })
              .then(resolve, reject)
          })
        })
      })

      await shutdown
      await canceledSpawn
      expect(spawnMock).not.toHaveBeenCalled()
    })

    it('coalesces a concurrent same-session-id spawn before launching a redundant shell (F3)', async () => {
      spawnMock.mockClear()
      const procA = { ...mockProc, pid: 1001 }
      spawnMock.mockReturnValueOnce(procA)

      // Hold both spawns past the existence check and inside the preflight so they
      // race to register the same id; release only after both are parked.
      let releasePreflight!: () => void
      prepareMacosTccLoginShellMock.mockReturnValue(
        new Promise<void>((resolve) => {
          releasePreflight = resolve
        })
      )

      const spawnA = provider.spawn({ cols: 80, rows: 24, sessionId: 'race-session' })
      const spawnB = provider.spawn({ cols: 132, rows: 44, sessionId: 'race-session' })
      await vi.waitFor(() => expect(prepareMacosTccLoginShellMock).toHaveBeenCalledTimes(2))
      releasePreflight()

      const [a, b] = await Promise.all([spawnA, spawnB])
      // The winner owns the tracked PTY; the loser attaches to it, not a second one.
      expect(a.isReattach).toBeUndefined()
      expect(b.isReattach).toBe(true)
      expect(b.pid).toBe(procA.pid)
      expect(provider.getPtyProcess('race-session')).toBe(procA)
      expect(spawnMock).toHaveBeenCalledOnce()
      expect(procA.resize).toHaveBeenCalledWith(132, 44)
    })

    it('invokes onSpawned callback', async () => {
      const onSpawned = vi.fn()
      provider.configure({ onSpawned })
      const { id, incarnationId } = await provider.spawn({ cols: 80, rows: 24 })
      expect(onSpawned).toHaveBeenCalledWith(id, incarnationId)
    })

    it('reports physical commit before post-spawn publication can fail', async () => {
      spawnMock.mockClear()
      const committed = vi.fn()
      provider.configure({
        onSpawned: () => {
          throw new Error('post-spawn publication failed')
        }
      })

      await expect(
        provider.spawn({ cols: 80, rows: 24, onPtySpawnCommitted: committed })
      ).rejects.toThrow('post-spawn publication failed')
      expect(spawnMock).toHaveBeenCalledOnce()
      expect(committed).toHaveBeenCalledOnce()
    })

    it.each(['commit', 'publication', 'data-listener', 'exit-listener'] as const)(
      'rolls back a Windows PTY when %s throws and permits a fresh same-id spawn',
      async (stage) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
        const id = 'failed-activation-session'
        const failure = new Error(`failed ${stage}`)
        const destroy = vi.fn()
        const failedProc = Object.assign(mockProc, { destroy })
        const disposeData = vi.fn()
        failedProc.onData.mockReturnValue({ dispose: disposeData })
        if (stage === 'publication') {
          provider.configure({
            onSpawned: () => {
              throw failure
            }
          })
        } else if (stage === 'data-listener') {
          failedProc.onData.mockImplementationOnce(() => {
            throw failure
          })
        } else if (stage === 'exit-listener') {
          failedProc.onExit.mockImplementationOnce(() => {
            throw failure
          })
        }

        await expect(
          provider.spawn({
            cols: 80,
            rows: 24,
            sessionId: id,
            cwd: 'C:\\repo',
            worktreeId: 'failed-worktree',
            onPtySpawnCommitted:
              stage === 'commit'
                ? () => {
                    throw failure
                  }
                : undefined
          })
        ).rejects.toBe(failure)

        expect(failedProc.kill.mock.calls.length + destroy.mock.calls.length).toBe(1)
        expect(provider.hasPty(id)).toBe(false)
        for (const state of [
          localState.ptyIncarnations,
          localState.ptyPhysicalExits,
          localState.ptyReportsChildExitStatus,
          localState.ptyInitialCwd,
          localState.ptyWorktreeId,
          localState.ptyWslDistroById,
          localState.ptyDisposables,
          localState.ptyExitDisposables,
          localState.ptyCleanupCallbacks,
          localState.startupIngressByPty
        ]) {
          expect(state.has(id)).toBe(false)
        }
        if (stage === 'exit-listener') {
          expect(disposeData).toHaveBeenCalledOnce()
        }
        provider.configure({})
        const replacement = createLocalPtyMockProcess({ get: () => undefined, set: () => {} })
        spawnMock.mockReturnValueOnce(replacement)
        const retry = await provider.spawn({ cols: 80, rows: 24, sessionId: id })
        expect(retry.id).toBe(id)
        expect(retry.isReattach).toBeUndefined()
        expect(provider.getPtyProcess(id)).toBe(replacement)
      }
    )

    it('keeps late failed-activation callbacks from changing a replacement incarnation', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const id = 'replacement-after-activation-failure'
      const failure = new Error('exit listener registration failed after subscribing')
      let lateData!: (data: string) => void
      let lateExit!: (info: { exitCode: number }) => void
      const disposeData = vi.fn()
      mockProc.onData.mockImplementationOnce((cb) => {
        lateData = cb
        return { dispose: disposeData }
      })
      mockProc.onExit.mockImplementationOnce((cb) => {
        lateExit = cb
        throw failure
      })
      mockProc.kill.mockImplementationOnce(() => {
        lateData('reentrant close bytes')
        lateExit({ exitCode: -1 })
      })
      const onData = vi.fn()
      const onExit = vi.fn()
      provider.configure({ onData, onExit })
      await expect(provider.spawn({ cols: 80, rows: 24, sessionId: id })).rejects.toBe(failure)
      const replacement = createLocalPtyMockProcess({ get: () => undefined, set: () => {} })
      spawnMock.mockReturnValueOnce(replacement)
      const result = await provider.spawn({ cols: 80, rows: 24, sessionId: id })
      const physicalExit = localState.ptyPhysicalExits.get(id)
      const physicalExitMarked = vi.spyOn(physicalExit!, 'markExited')

      lateData('late failed-owner bytes')
      lateExit({ exitCode: 0 })

      expect(disposeData).toHaveBeenCalledOnce()
      expect(provider.getPtyProcess(id)).toBe(replacement)
      expect(localState.ptyIncarnations.get(id)).toBe(result.incarnationId)
      expect(localState.ptyPhysicalExits.get(id)).toBe(physicalExit)
      expect(physicalExitMarked).not.toHaveBeenCalled()
      expect(onData).not.toHaveBeenCalled()
      expect(onExit).not.toHaveBeenCalled()
      expect(replacement.kill).not.toHaveBeenCalled()
    })

    it('neutralizes POSIX close-time signals after failed activation termination', async () => {
      const failure = new Error('publication failed')
      const rootKill = mockProc.kill
      const destroy = vi.fn(() => {
        mockProc.kill()
      })
      Object.assign(mockProc, { destroy })
      provider.configure({
        onSpawned: () => {
          throw failure
        }
      })

      await expect(
        provider.spawn({
          cols: 80,
          rows: 24,
          sessionId: 'failed-posix-activation'
        })
      ).rejects.toBe(failure)

      expect(rootKill).toHaveBeenCalledOnce()
      expect(destroy).toHaveBeenCalledOnce()
      mockProc.kill()
      expect(rootKill).toHaveBeenCalledOnce()
      expect(provider.hasPty('failed-posix-activation')).toBe(false)
    })

    it.each(['dispose', 'kill'] as const)(
      'preserves the spawn error when %s and cleanup diagnostics also throw',
      async (stage) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
        const failure = new Error('activation failed')
        const cleanupFailure = new Error('secondary cleanup failed')
        const log = vi.spyOn(console, 'error').mockImplementation(() => {
          throw cleanupFailure
        })
        if (stage === 'dispose') {
          mockProc.onData.mockReturnValueOnce({
            dispose: () => {
              throw cleanupFailure
            }
          })
          mockProc.onExit.mockImplementationOnce(() => {
            throw failure
          })
        } else {
          mockProc.kill.mockImplementationOnce(() => {
            throw cleanupFailure
          })
          provider.configure({
            onSpawned: () => {
              throw failure
            }
          })
        }
        try {
          await expect(
            provider.spawn({
              cols: 80,
              rows: 24,
              sessionId: 'cleanup-failure-session'
            })
          ).rejects.toBe(failure)
          expect(provider.hasPty('cleanup-failure-session')).toBe(false)
          expect(localState.ptyDisposables.has('cleanup-failure-session')).toBe(false)
          expect(localState.ptyPhysicalExits.has('cleanup-failure-session')).toBe(false)
          expect(localState.startupIngressByPty.has('cleanup-failure-session')).toBe(false)
        } finally {
          log.mockRestore()
        }
      }
    )

    it.each(['terminated', 'unavailable', 'throws'] as const)(
      'keeps deferred Windows rollback failure bound to the old process (%s)',
      async (outcome) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
        const failure = new Error('publication failed')
        const nativeFailure = new Error('deferred close failed')
        let deferredError: ((error: unknown) => void) | undefined
        mockProc.kill.mockImplementationOnce((...args: unknown[]) => {
          deferredError = args[1] as typeof deferredError
        })
        provider.configure({
          onSpawned: () => {
            throw failure
          }
        })
        await expect(
          provider.spawn({ cols: 80, rows: 24, sessionId: 'deferred-old-owner' })
        ).rejects.toBe(failure)
        const oldProc = mockProc
        const replacement = createLocalPtyMockProcess({ get: () => undefined, set: () => {} })
        spawnMock.mockReturnValueOnce(replacement)
        provider.configure({ onSpawned: undefined })
        await provider.spawn({ cols: 80, rows: 24, sessionId: 'deferred-old-owner' })
        terminatePtyJobMock.mockImplementationOnce(() => {
          if (outcome === 'throws') {
            throw new Error('fallback unavailable')
          }
          return outcome
        })
        expect(deferredError).toBeTypeOf('function')
        const log = vi.spyOn(console, 'error')
        deferredError!(nativeFailure)
        deferredError!(nativeFailure)
        const { rollbackLocalPtySpawn } = await import('./local-pty-termination')
        rollbackLocalPtySpawn('deferred-old-owner', 'old-incarnation', oldProc, {
          physicallyExited: false
        })
        expect(terminatePtyJobMock).toHaveBeenCalledExactlyOnceWith(oldProc)
        expect(oldProc.kill).toHaveBeenCalledOnce()
        expect(replacement.kill).not.toHaveBeenCalled()
        expect(provider.getPtyProcess('deferred-old-owner')).toBe(replacement)
        expect(localState.ptyPhysicalExits.has('deferred-old-owner')).toBe(true)
        expect(log).toHaveBeenCalledExactlyOnceWith(
          '[pty] failed-spawn termination failed',
          expect.objectContaining({ error: nativeFailure, id: 'deferred-old-owner' })
        )
        log.mockRestore()
      }
    )

    it.each(['terminated', 'unavailable', 'throws'] as const)(
      'attempts only owned-job fallback after Windows rollback kill fails (%s)',
      async (outcome) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
        const failure = new Error('publication failed')
        const killFailure = new Error('native close rejected')
        const destroy = vi.fn()
        Object.assign(mockProc, { destroy })
        mockProc.kill.mockImplementationOnce(() => {
          throw killFailure
        })
        terminatePtyJobMock.mockImplementationOnce(() => {
          if (outcome === 'throws') {
            throw new Error('job diagnostic failed')
          }
          return outcome
        })
        provider.configure({
          onSpawned: () => {
            throw failure
          }
        })

        await expect(
          provider.spawn({ cols: 80, rows: 24, sessionId: 'failed-job-fallback' })
        ).rejects.toBe(failure)

        expect(terminatePtyJobMock).toHaveBeenCalledExactlyOnceWith(mockProc)
        expect(mockProc.kill).toHaveBeenCalledOnce()
        expect(destroy).not.toHaveBeenCalled()
        expect(provider.hasPty('failed-job-fallback')).toBe(false)
      }
    )

    it.each(['win32', 'linux'])(
      'does not close or signal again after synchronous physical exit on %s',
      async (platform) => {
        Object.defineProperty(process, 'platform', { configurable: true, value: platform })
        const failure = new Error('registration failed after synchronous exit')
        const rootKill = mockProc.kill
        const destroy = vi.fn(() => {
          if (platform !== 'win32') {
            mockProc.kill()
          }
        })
        Object.assign(mockProc, { destroy })
        mockProc.onExit.mockImplementationOnce((cb) => {
          cb({ exitCode: 0 })
          throw failure
        })

        await expect(
          provider.spawn({
            cols: 80,
            rows: 24,
            sessionId: 'synchronous-exit-session'
          })
        ).rejects.toBe(failure)

        expect(destroy).toHaveBeenCalledOnce()
        expect(rootKill).not.toHaveBeenCalled()
        expect(provider.hasPty('synchronous-exit-session')).toBe(false)
        expect(localState.ptyExitDisposables.has('synchronous-exit-session')).toBe(false)
      }
    )

    it('releases the native handle when synchronous physical-exit disposal throws', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      const failure = new Error('exit disposal failed')
      const destroy = vi.fn()
      Object.assign(mockProc, { destroy })
      mockProc.onData.mockReturnValueOnce({
        dispose: () => {
          throw failure
        }
      })
      mockProc.onExit.mockImplementationOnce((cb) => {
        cb({ exitCode: 0 })
        return { dispose: vi.fn() }
      })

      await expect(
        provider.spawn({
          cols: 80,
          rows: 24,
          sessionId: 'sync-exit-disposal-failure'
        })
      ).rejects.toBe(failure)

      expect(destroy).toHaveBeenCalledOnce()
      expect(mockProc.kill).not.toHaveBeenCalled()
      expect(provider.hasPty('sync-exit-disposal-failure')).toBe(false)
      expect(localState.startupIngressByPty.has('sync-exit-disposal-failure')).toBe(false)
    })

    it('drains held startup bytes once on natural exit without accepting late data', async () => {
      const onData = vi.fn()
      provider.onData(onData)
      const { id } = await provider.spawn({
        cols: 80,
        rows: 24,
        startupIngress: {
          colors: { foreground: '#2e3434', background: '#ffffff' },
          deadlineMs: 5_000
        }
      })
      const acceptData = mockProc.onData.mock.calls[0][0]
      const partialQuery = '\x1b]10;'
      acceptData(partialQuery)
      expect(onData).not.toHaveBeenCalled()

      exitCb?.({ exitCode: 0 })
      acceptData('late bytes')

      expect(onData).toHaveBeenCalledExactlyOnceWith({ id, data: partialQuery })
      expect(provider.hasPty(id)).toBe(false)
    })

    it('handles disposer reentry into natural exit only once', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      let savedExit!: (info: { exitCode: number }) => void
      const destroy = vi.fn()
      Object.assign(mockProc, { destroy })
      mockProc.onData.mockReturnValueOnce({ dispose: () => savedExit({ exitCode: -1 }) })
      mockProc.onExit.mockImplementationOnce((cb) => {
        savedExit = cb
        return { dispose: vi.fn() }
      })
      const onExit = vi.fn()
      const firstListener = vi.fn()
      const lastListener = vi.fn()
      provider.configure({ onExit })
      provider.onExit(firstListener)
      provider.onExit(lastListener)
      const { id, incarnationId } = await provider.spawn({ cols: 80, rows: 24 })

      expect(() => savedExit({ exitCode: 0 })).not.toThrow()

      const cause = { kind: 'exited', exitCode: 0 }
      expect(destroy).toHaveBeenCalledOnce()
      expect(onExit).toHaveBeenCalledExactlyOnceWith(id, 0, incarnationId, cause)
      expect(firstListener).toHaveBeenCalledExactlyOnceWith({ id, code: 0, incarnationId, cause })
      expect(lastListener).toHaveBeenCalledExactlyOnceWith({ id, code: 0, incarnationId, cause })
      expect(provider.hasPty(id)).toBe(false)
    })

    it.each(['dispose', 'publication', 'listener'] as const)(
      'completes natural-exit lifecycle fanout when %s throws',
      async (stage) => {
        const failure = new Error(`natural-exit ${stage} failed`)
        const destroy = vi.fn()
        Object.assign(mockProc, { destroy })
        if (stage === 'dispose') {
          mockProc.onData.mockReturnValueOnce({
            dispose: () => {
              throw failure
            }
          })
        }
        const onExit = vi.fn(() => {
          if (stage === 'publication') {
            throw failure
          }
        })
        const firstListener = vi.fn(() => {
          if (stage === 'listener') {
            throw failure
          }
        })
        const lastListener = vi.fn()
        provider.configure({ onExit })
        provider.onExit(firstListener)
        provider.onExit(lastListener)
        const { id, incarnationId } = await provider.spawn({ cols: 80, rows: 24 })

        expect(() => exitCb?.({ exitCode: 0 })).toThrow(failure)

        const cause = { kind: 'exited', exitCode: 0 }
        expect(onExit).toHaveBeenCalledExactlyOnceWith(id, 0, incarnationId, cause)
        expect(firstListener).toHaveBeenCalledExactlyOnceWith({ id, code: 0, incarnationId, cause })
        expect(lastListener).toHaveBeenCalledExactlyOnceWith({ id, code: 0, incarnationId, cause })
        expect(destroy).toHaveBeenCalledOnce()
        expect(provider.hasPty(id)).toBe(false)
        expect(localState.ptyIncarnations.has(id)).toBe(false)
        expect(localState.ptyDisposables.has(id)).toBe(false)
        expect(localState.ptyExitDisposables.has(id)).toBe(false)
        expect(localState.ptyPhysicalExits.has(id)).toBe(false)
        expect(localState.startupIngressByPty.has(id)).toBe(false)
      }
    )
  })
})
