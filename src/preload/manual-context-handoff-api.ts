import type { IpcRenderer } from 'electron'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  type OfflineContextHandoffApi
} from '../shared/shared-project-context/manual-handoff-ipc'

/** Expose only from an explicitly approved offline preload entry point. */
export function createOfflineContextHandoffApi(
  ipc: Pick<IpcRenderer, 'invoke'>
): OfflineContextHandoffApi {
  return {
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
