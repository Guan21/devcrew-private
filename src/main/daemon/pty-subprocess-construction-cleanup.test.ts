import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as pty from 'node-pty'
import { createDaemonPtySubprocessHandle } from './pty-subprocess/subprocess-handle'
import { mockPtyProcess } from './pty-subprocess-test-harness'

const foreground = vi.hoisted(() => ({
  recordOutput: vi.fn(),
  markDead: vi.fn(),
  getForegroundProcess: vi.fn(() => null),
  confirmForegroundProcess: vi.fn(async () => null),
  confirmShellForeground: vi.fn(async () => false)
}))

vi.mock('./pty-subprocess/foreground-process-tracker', () => ({
  createPtyForegroundProcessTracker: () => foreground
}))
vi.mock('../pty/posix-pty-process-groups', () => ({
  forceKillPosixPtyProcessGroups: (_pid: number, fallback: () => void) => fallback()
}))

function fixture() {
  const proc = {
    ...mockPtyProcess(4242),
    destroy: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
    clear: vi.fn()
  }
  const originalKill = proc.kill
  const order: string[] = []
  originalKill.mockImplementation(() => {
    order.push('kill')
  })
  proc.destroy.mockImplementation(() => {
    order.push('destroy')
    // Model node-pty's late socket-close signal through the current kill method.
    proc.kill('SIGHUP')
  })
  const dataDispose = vi.fn()
  const registerData = proc.onData.getMockImplementation()!
  proc.onData.mockImplementation((callback) => {
    registerData(callback)
    return { dispose: dataDispose }
  })
  const construct = () =>
    createDaemonPtySubprocessHandle({
      process: proc as unknown as pty.IPty,
      shellPath: 'bash',
      spawnCwd: process.cwd(),
      env: {},
      startupCommandDeliveredInShellArgs: false,
      reportsChildExitStatus: true,
      sessionId: 'construction-cleanup',
      startupAgentRecognition: null
    })
  return { proc, originalKill, order, dataDispose, construct }
}

describe.each(['darwin', 'linux', 'win32'] as const)('%s construction rollback', (platform) => {
  const platformDescriptor = Object.getOwnPropertyDescriptor(process, 'platform')!
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: platform })
    vi.clearAllMocks()
    vi.spyOn(process, 'kill').mockReturnValue(true)
  })
  afterEach(() => {
    Object.defineProperty(process, 'platform', platformDescriptor)
    vi.restoreAllMocks()
  })

  it('cleans the exact native process when data listener registration throws', () => {
    const f = fixture()
    const canary = mockPtyProcess(4343)
    const error = new Error('data registration failed')
    f.proc.onData.mockImplementation(() => {
      throw error
    })

    expect(f.construct).toThrow(error)
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.proc.onExit).not.toHaveBeenCalled()
    expect(canary.kill).not.toHaveBeenCalled()
    expect(f.proc.destroy).toHaveBeenCalledTimes(platform === 'win32' ? 0 : 1)
  })

  it('disposes the acquired data listener when exit listener registration throws', () => {
    const f = fixture()
    const error = new Error('exit registration failed')
    f.proc.onExit.mockImplementation(() => {
      throw error
    })

    expect(f.construct).toThrow(error)
    expect(f.dataDispose).toHaveBeenCalledOnce()
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.proc.destroy).toHaveBeenCalledTimes(platform === 'win32' ? 0 : 1)
  })

  it('retains the construction error and releases native ownership when listener disposal throws', () => {
    const f = fixture()
    const error = new Error('original construction failure')
    f.proc.onExit.mockImplementation(() => {
      throw error
    })
    f.dataDispose.mockImplementation(() => {
      throw new Error('listener disposal failure')
    })

    let caught: unknown
    try {
      f.construct()
    } catch (failure) {
      caught = failure
    }
    expect(caught).toBe(error)
    expect(f.dataDispose).toHaveBeenCalledOnce()
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.proc.destroy).toHaveBeenCalledTimes(platform === 'win32' ? 0 : 1)
  })

  it('terminates once and respects platform native close ordering', () => {
    const f = fixture()
    const error = new Error('exit registration failed')
    f.proc.onExit.mockImplementation(() => {
      throw error
    })

    expect(f.construct).toThrow(error)
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.order).toEqual(platform === 'win32' ? ['kill'] : ['kill', 'destroy'])
    if (platform !== 'win32') {
      expect(f.proc.kill).not.toBe(f.originalKill)
      f.proc.kill('SIGHUP')
      expect(f.originalKill).toHaveBeenCalledOnce()
    }
  })

  it('releases exited ConPTY ownership without signaling an exited POSIX process', () => {
    const f = fixture()
    const error = new Error('registration failed after synchronous exit')
    f.proc.onExit.mockImplementation((callback) => {
      callback({ exitCode: 0 })
      throw error
    })

    expect(f.construct).toThrow(error)
    expect(f.originalKill).toHaveBeenCalledTimes(platform === 'win32' ? 1 : 0)
    expect(f.dataDispose).toHaveBeenCalledOnce()
    if (platform !== 'win32') {
      f.proc.kill('SIGHUP')
      expect(f.originalKill).not.toHaveBeenCalled()
    }
  })

  it('preserves the original registration error when native cleanup also throws', () => {
    const f = fixture()
    const error = new Error('original registration failure')
    f.proc.onExit.mockImplementation(() => {
      throw error
    })
    f.originalKill.mockImplementation(() => {
      throw new Error('native cleanup unavailable')
    })
    f.proc.destroy.mockImplementation(() => {
      throw new Error('native destroy unavailable')
    })
    let caught: unknown
    try {
      f.construct()
    } catch (failure) {
      caught = failure
    }
    expect(caught).toBe(error)
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.dataDispose).toHaveBeenCalledOnce()
    expect(f.proc.destroy).toHaveBeenCalledTimes(platform === 'win32' ? 0 : 1)
  })

  it('retires retained native callbacks before returning a construction failure', () => {
    const f = fixture()
    const error = new Error('exit registration failed after retaining callbacks')
    const registerExit = f.proc.onExit.getMockImplementation()!
    f.proc.onExit.mockImplementation((callback) => {
      registerExit(callback)
      throw error
    })

    expect(f.construct).toThrow(error)
    const outputCalls = foreground.recordOutput.mock.calls.length
    const deadCalls = foreground.markDead.mock.calls.length
    f.proc._simulateData('late native data')
    f.proc._simulateExit(0)
    f.proc._simulateData('data after retained exit')
    f.proc._simulateExit(1)
    expect(foreground.recordOutput).toHaveBeenCalledTimes(outputCalls)
    expect(foreground.markDead).toHaveBeenCalledTimes(deadCalls)
    expect(f.originalKill).toHaveBeenCalledOnce()
    expect(f.dataDispose).toHaveBeenCalledOnce()
  })
})
