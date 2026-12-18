import { ipcRenderer } from 'electron'
import { getOrcaBuildProfile } from '../../shared/corporate-build-profile'
import type { SessionNativeExecutionApi } from '../../shared/session-native-execution'

export const sessionNativeExecutionApi: SessionNativeExecutionApi = {
  listAttempts: ({ projectId, workspaceId }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve([])
      : ipcRenderer.invoke('isolated-native:list-attempts', { projectId, workspaceId }),
  workspaces: ({ projectId }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve([])
      : ipcRenderer.invoke('isolated-native:workspaces', { projectId }),
  readAttempt: ({ projectId, workspaceId, attemptId }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ availability: 'NOT_PROVEN', reason: 'AUTHORIZATION_REQUIRED' })
      : ipcRenderer.invoke('isolated-native:read-attempt', { projectId, workspaceId, attemptId }),
  enabled: () =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve(false)
      : ipcRenderer.invoke('isolated-native:enabled'),
  authorize: ({ projectId, workspaceId }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ availability: 'NOT_PROVEN' })
      : ipcRenderer.invoke('isolated-native:authorize', { projectId, workspaceId }),
  read: ({ projectId }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ availability: 'NOT_PROVEN' })
      : ipcRenderer.invoke('isolated-native:read', { projectId }),
  prepare: ({ projectId, workspaceId, prompt }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ availability: 'NOT_PROVEN', state: 'BLOCKED' })
      : ipcRenderer.invoke('isolated-native:prepare', {
          projectId,
          workspaceId,
          ...(prompt === undefined ? {} : { prompt })
        }),
  submit: ({ operationRef }) =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve({ availability: 'NOT_PROVEN', state: 'BLOCKED' })
      : ipcRenderer.invoke('isolated-native:submit', { operationRef }),
  revoke: () =>
    getOrcaBuildProfile() === 'corporate'
      ? Promise.resolve()
      : ipcRenderer.invoke('isolated-native:revoke'),
  onInvalidated: (listener) => {
    if (getOrcaBuildProfile() === 'corporate') {
      return () => {}
    }
    const clear = () => listener()
    ipcRenderer.on('isolated-native:invalidated', clear)
    return () => ipcRenderer.removeListener('isolated-native:invalidated', clear)
  }
}
