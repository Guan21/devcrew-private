import { expect, it, vi } from 'vitest'
import { ipcRenderer } from 'electron'
import { harnessControlApi } from './harness-control-bridge'
vi.mock('electron', () => ({
  ipcRenderer: { invoke: vi.fn(), on: vi.fn(), removeListener: vi.fn() }
}))

it('uses a signal only and removes exactly its own listener', async () => {
  const listener = vi.fn()
  const off = harnessControlApi.onPendingChange!(listener)
  const [channel, callback] = vi.mocked(ipcRenderer.on).mock.calls[0]
  expect(channel).toBe('harness:pending-changed')
  callback({} as Electron.IpcRendererEvent, 'untrusted')
  expect(listener).toHaveBeenCalledExactlyOnceWith()
  off()
  expect(ipcRenderer.removeListener).toHaveBeenCalledExactlyOnceWith(channel, callback)
})
it('separates discovery and retry from start and resume', async () => {
  const input = {
    target: {
      run: 'run_1',
      digest: 'b'.repeat(64),
      worktree: 'identity:wt2:local:x',
      maxParallel: 1
    },
    sessionId: 'x',
    revision: 'y'
  }
  vi.mocked(ipcRenderer.invoke).mockResolvedValue(null)
  expect(await harnessControlApi.pending!()).toEqual([])
  expect(await harnessControlApi.requestRetry!(input)).toBe(false)
  expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(1, 'harness:control', { type: 'pending' })
  expect(ipcRenderer.invoke).toHaveBeenNthCalledWith(2, 'harness:control', {
    type: 'requestRetry',
    input
  })
})
