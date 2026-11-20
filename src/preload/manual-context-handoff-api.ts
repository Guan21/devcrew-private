import type { IpcRenderer } from 'electron'
import {
  OFFLINE_CONTEXT_HANDOFF_CHANNEL,
  OFFLINE_CONTEXT_RETIRE_CHANNEL,
  OFFLINE_TEAM_MAP_CHANNEL,
  type OfflineProjectMapSnapshot,
  type OfflineContextHandoffApi
} from '../shared/shared-project-context/manual-handoff-ipc'

/** Expose only from an explicitly approved offline preload entry point. */
export function createOfflineContextHandoffApi(
  ipc: Pick<IpcRenderer, 'invoke' | 'on' | 'removeListener'>
): OfflineContextHandoffApi {
  let nextMapId = 0
  return {
    watchMap: (projectId, listener) => {
      const id = ++nextMapId
      let active = true
      const onMap = (
        _event: unknown,
        receivedId: number,
        snapshot: OfflineProjectMapSnapshot | null
      ) => {
        if (
          active &&
          receivedId === id &&
          (snapshot === null || snapshot.projectId === projectId)
        ) {
          listener(snapshot)
        }
      }
      ipc.on(OFFLINE_TEAM_MAP_CHANNEL, onMap)
      const stop = () =>
        ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'stopTeamMap', id).catch(() => {})
      void ipc.invoke(OFFLINE_CONTEXT_HANDOFF_CHANNEL, 'watchTeamMap', { id, projectId }).then(
        () => {
          if (!active) {
            void stop()
          }
        },
        () => {}
      )
      return () => {
        active = false
        ipc.removeListener(OFFLINE_TEAM_MAP_CHANNEL, onMap)
        void stop()
      }
    },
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
