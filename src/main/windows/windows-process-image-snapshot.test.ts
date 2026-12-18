import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __setWindowsProcessTreeLoaderForTests,
  __setWindowsProcessTreeRequireForTests,
  readWindowsProcessImageSnapshot,
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessTableFresh
} from './windows-process-table'

const PID = 123
const CREATED = 1_700_000_000_000
const IMAGE = 'C:\\Program Files\\Codex\\codex.exe'
const snapshot = { pid: PID, creationTimeMs: CREATED, imagePath: IMAGE }

function install(options: { flags?: number; result?: unknown; throws?: boolean } = {}) {
  const getAllProcesses = vi.fn(
    (
      callback: (rows: { pid: number; ppid: number; name: string; commandLine?: string }[]) => void,
      _flags?: number
    ) => callback([{ pid: process.pid, ppid: 0, name: 'test.exe', commandLine: 'test.exe' }])
  )
  const getProcessImageSnapshot = vi.fn(
    (callback: (row: typeof snapshot | undefined) => void, _pid: number) => {
      if (options.throws) {
        throw new Error('access denied')
      }
      callback(('result' in options ? options.result : snapshot) as typeof snapshot | undefined)
    }
  )
  __setWindowsProcessTreeLoaderForTests(() => ({
    ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
    supportedProcessDataFlags: options.flags ?? 15,
    getAllProcesses,
    getProcessImageSnapshot
  }))
  return { getAllProcesses, getProcessImageSnapshot }
}

afterEach(() => {
  vi.useRealTimers()
  __setWindowsProcessTreeRequireForTests()
  __setWindowsProcessTreeLoaderForTests()
})

describe('targeted Windows process image snapshots', () => {
  it('blocks re-entry after timeout until the outstanding image callback drains', async () => {
    vi.useFakeTimers()
    let complete: ((row: typeof snapshot | undefined) => void) | undefined
    const query = vi.fn((callback: (row: typeof snapshot | undefined) => void, _pid: number) => {
      complete = callback
    })
    __setWindowsProcessTreeLoaderForTests(() => ({
      ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
      supportedProcessDataFlags: 15,
      getAllProcesses: vi.fn(),
      getProcessImageSnapshot: query
    }))
    const first = readWindowsProcessImageSnapshot(PID, CREATED)
    await vi.advanceTimersByTimeAsync(3001)
    await expect(first).resolves.toEqual({ status: 'unavailable', reason: 'timed-out' })
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'wedged'
    })
    expect(query).toHaveBeenCalledTimes(1)
    complete!(snapshot)
    query.mockImplementation((callback) => callback(snapshot))
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'available',
      ...snapshot
    })
    expect(query).toHaveBeenCalledTimes(2)
    // The late callback cannot rewrite the timed-out first result.
    await expect(first).resolves.toEqual({ status: 'unavailable', reason: 'timed-out' })
  })

  it('queries only the requested PID and binds the image to its creation-time snapshot', async () => {
    const native = install()
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'available',
      ...snapshot
    })
    expect(native.getProcessImageSnapshot).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      PID
    )
    expect(native.getAllProcesses).not.toHaveBeenCalled()
  })

  it('does not query images during ordinary identity or detailed scans', async () => {
    const native = install()
    await readWindowsProcessIdentityTableFresh()
    await readWindowsProcessTableFresh()
    expect(native.getAllProcesses.mock.calls.map((call) => call[1])).toEqual([4, 6])
    expect(native.getProcessImageSnapshot).not.toHaveBeenCalled()
  })

  it('requires compiled image support even when the JS method exists', async () => {
    const native = install({ flags: 7 })
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'unsupported'
    })
    expect(native.getProcessImageSnapshot).not.toHaveBeenCalled()
  })

  it('requires the optional query method even when the binary claims the bit', async () => {
    __setWindowsProcessTreeLoaderForTests(() => ({
      ProcessDataFlag: { None: 0, CommandLine: 2, CreationTime: 4 },
      supportedProcessDataFlags: 15,
      getAllProcesses: vi.fn()
    }))
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'unsupported'
    })
  })

  it('reports absence without using the table or a shell fallback', async () => {
    __setWindowsProcessTreeLoaderForTests(() => null)
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'unsupported'
    })
  })

  it.each([
    undefined,
    { ...snapshot, pid: PID + 1 },
    { ...snapshot, creationTimeMs: CREATED + 1 },
    { ...snapshot, creationTimeMs: undefined },
    { ...snapshot, imagePath: '' }
  ])('keeps missing or mismatched native facts unavailable: %j', async (result) => {
    install({ result })
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'identity-or-image-unavailable'
    })
  })

  it('does not infer exit or continuity from access denial', async () => {
    install({ throws: true })
    await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
      status: 'unavailable',
      reason: 'query-failed'
    })
  })

  it('adapts the optional bare-addon query without taking a process-list snapshot', async () => {
    const query = vi.fn((callback: (row: typeof snapshot | undefined) => void, _pid: number) =>
      callback(snapshot)
    )
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!
    Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
    try {
      __setWindowsProcessTreeRequireForTests((specifier) => {
        if (specifier === '@vscode/windows-process-tree') {
          throw new Error('absent')
        }
        return {
          getProcessList: vi.fn(),
          getProcessImageSnapshot: query,
          supportedProcessDataFlags: 15
        }
      })
      await expect(readWindowsProcessImageSnapshot(PID, CREATED)).resolves.toEqual({
        status: 'available',
        ...snapshot
      })
      expect(query).toHaveBeenCalledExactlyOnceWith(expect.any(Function), PID)
    } finally {
      Object.defineProperty(process, 'platform', platform)
    }
  })

  it.each([0, -1, 1.5, Number.NaN])(
    'rejects an invalid PID before native work: %s',
    async (pid) => {
      const native = install()
      await expect(readWindowsProcessImageSnapshot(pid, CREATED)).resolves.toEqual({
        status: 'unavailable',
        reason: 'invalid-identity'
      })
      expect(native.getProcessImageSnapshot).not.toHaveBeenCalled()
    }
  )
})
