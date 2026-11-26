import { ipcRenderer } from 'electron'
import type { RunProjectAssignmentApi } from './run-project-assignment-api'
export const runProjectAssignmentApi: RunProjectAssignmentApi = {
  options: () => ipcRenderer.invoke('run-assignment:options'),
  select: (args) => ipcRenderer.invoke('run-assignment:select', args),
  mutate: (args) => ipcRenderer.invoke('run-assignment:mutate', args)
}
