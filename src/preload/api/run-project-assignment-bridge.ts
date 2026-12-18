import { ipcRenderer } from 'electron'
import type { RunProjectAssignmentApi } from './run-project-assignment-api'
export const runProjectAssignmentApi: RunProjectAssignmentApi = {
  records: (scope) => ipcRenderer.invoke('run-assignment:records', scope),
  onRecordsInvalidated: (listener) => {
    const clear = () => listener()
    ipcRenderer.on('run-assignment:records-invalidated', clear)
    return () => ipcRenderer.removeListener('run-assignment:records-invalidated', clear)
  },
  options: () => ipcRenderer.invoke('run-assignment:options'),
  select: (args) => ipcRenderer.invoke('run-assignment:select', args),
  mutate: (args) => ipcRenderer.invoke('run-assignment:mutate', args)
}
