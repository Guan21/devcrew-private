import type { IpcRenderer } from 'electron'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  OFFLINE_CONTEXT_RETIRE_CHANNEL,
  type OfflineContextHandoffApi
} from '../shared/shared-project-context/manual-handoff-ipc'

/** Expose only from an explicitly approved offline preload entry point. */
export function createOfflineContextHandoffApi(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>
): OfflineContextHandoffApi {
  return {
    loadMap: (projectId) => ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'loadMap', projectId),
    onRetired: (listener) => {
      const onRetired = () => listener()
      ipc.on(OFFLINE_CONTEXT_RETIRE_CHANNEL, onRetired)
      return () => {
        ipc.removeListener(OFFLINE_CONTEXT_RETIRE_CHANNEL, onRetired)
      }
    },
    preview: ({ projectId, taskId }) =>
      ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'preview', { projectId, taskId }),
    save: ({ json, selectionGeneration }) =>
      ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'save', { json, selectionGeneration }),
    recipient: ({ projectId, taskId }) =>
      ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'recipient', { projectId, taskId }),
    open: ({ sha256 }, { expected, generation }) =>
      ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'open', {
        sha256,
        recipient: { expected, generation }
      })
  }
}
