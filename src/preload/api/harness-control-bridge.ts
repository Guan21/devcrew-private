import { ipcRenderer } from 'electron'
import type { HarnessControlApi } from '../../shared/harness/control'

export const harnessControlApi: HarnessControlApi = {
  request: (input) => ipcRenderer.invoke('harness:control', input),
  pending: async () => (await ipcRenderer.invoke('harness:control', { type: 'pending' })) ?? [],
  onPendingChange: (callback) => {
    const signal = () => callback()
    ipcRenderer.on('harness:pending-changed', signal)
    return () => ipcRenderer.removeListener('harness:pending-changed', signal)
  },
  requestRetry: async (input) =>
    (await ipcRenderer.invoke('harness:control', { type: 'requestRetry', input })) === true
}
