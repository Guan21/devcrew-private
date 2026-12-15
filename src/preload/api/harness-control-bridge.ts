import { ipcRenderer } from 'electron'
import type { HarnessControlApi } from '../../shared/harness/control'

export const harnessControlApi: HarnessControlApi = {
  request: (input) => ipcRenderer.invoke('harness:control', input)
}
