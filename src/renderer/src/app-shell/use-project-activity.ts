import { useEffect, useState } from 'react'
import type { DevelopmentEvent } from '../../../shared/development-event-types'
import type { OfflineProjectMapSnapshot } from '../../../shared/shared-project-context/manual-handoff-ipc'
import type { MapWorkspace } from '../components/project-map/map-workspace'
import { readProjectGitEvents } from './project-git-events'
import { attemptActivity } from './project-execution-events'

function ipcFailure(error: unknown, channel: string) {
  // Optional sources do not install their IPC handler without approval.
  return error instanceof Error && error.message.endsWith(`No handler registered for '${channel}'`)
    ? 'unavailable'
    : 'error'
}

type Source<T> = T | 'loading' | 'unavailable' | 'error'

// The parent remounts this subscription for each selection, including A → B → A.
export function useProjectActivity(projectId: string, workspace: MapWorkspace | undefined) {
  const [git, setGit] = useState<Source<DevelopmentEvent[]>>(workspace ? 'loading' : 'unavailable')
  const [attempts, setAttempts] = useState<Source<DevelopmentEvent[]>>('unavailable')
  const [map, setMap] = useState<Source<OfflineProjectMapSnapshot>>('unavailable')
  useEffect(() => {
    if (!workspace) {
      return
    }
    let active = true
    const cache = {}
    let timer: ReturnType<typeof setTimeout>
    const read = async () => {
      try {
        const events = await readProjectGitEvents(projectId, workspace, cache)
        if (active) {
          setGit(events?.filter((e) => e.projectId === projectId) ?? 'unavailable')
        }
      } catch {
        if (active) {
          setGit('error')
        }
      }
      if (active) {
        timer = setTimeout(read, 5000)
      }
    }
    void read()
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [projectId, workspace])

  useEffect(() => {
    const api = window.api?.projectSource?.offlineContext
    if (!api) {
      return
    }
    let active = true
    let live = false
    const accept = (snapshot: OfflineProjectMapSnapshot | null) => {
      if (active) {
        setMap(
          !snapshot
            ? 'unavailable'
            : snapshot.projectId === projectId &&
                snapshot.tasks.every((task) => task.projectId === projectId)
              ? snapshot
              : 'error'
        )
      }
    }
    const retire = api.onRetired(() => {
      active = false
      setMap('unavailable')
    })
    setMap('loading')
    const stop = api.watchMap?.(projectId, (snapshot) => {
      live = true
      accept(snapshot)
    })
    void api
      .loadMap(projectId)
      .then((snapshot) => {
        if (!live) {
          accept(snapshot)
        }
      })
      .catch((error: unknown) => {
        if (active && !live) {
          setMap(ipcFailure(error, 'offline-context:handoff'))
        }
      })
    return () => {
      active = false
      stop?.()
      retire()
    }
  }, [projectId])

  useEffect(() => {
    const api = window.api?.sessionNativeExecution
    if (!workspace || !api?.listAttempts) {
      return
    }
    const { workspaceId } = workspace
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const revoke = api.onInvalidated(() => {
      active = false
      clearTimeout(timer)
      setAttempts('unavailable')
    })
    const list = api.listAttempts
    const read = async () => {
      try {
        const rows = await list({ projectId, workspaceId })
        if (active) {
          setAttempts(rows.length ? attemptActivity(projectId, workspaceId, rows) : 'unavailable')
          timer = setTimeout(read, 30000)
        }
      } catch (error) {
        if (active) {
          setAttempts(ipcFailure(error, 'isolated-native:list-attempts'))
        }
      }
    }
    setAttempts('loading')
    void read()
    return () => {
      active = false
      clearTimeout(timer)
      revoke()
    }
  }, [projectId, workspace])
  return { git, map, attempts }
}
