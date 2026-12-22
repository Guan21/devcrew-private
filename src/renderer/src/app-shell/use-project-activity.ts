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

type Activity = Source<DevelopmentEvent[]>

function pollActivity(
  read: () => Promise<DevelopmentEvent[] | 'unavailable'>,
  publish: (value: Activity) => void,
  delay: number,
  onInvalidated?: (stop: () => void) => () => void
) {
  let active = true
  let timer: ReturnType<typeof setTimeout> | undefined
  function stop() {
    active = false
    clearTimeout(timer)
  }
  const unsubscribe = onInvalidated?.(() => {
    stop()
    publish('unavailable')
  })
  async function refresh() {
    if (!active) {
      return
    }
    let result: Activity
    try {
      result = await read()
    } catch (error) {
      if (!active) {
        return
      }
      if (onInvalidated) {
        // Failed native reads must wait for a new subscription.
        publish(ipcFailure(error, 'isolated-native:list-attempts'))
        return
      }
      result = 'error'
    }
    if (!active) {
      return
    }
    publish(result)
    if (active) {
      timer = setTimeout(refresh, delay)
    }
  }
  if (active) {
    publish('loading')
    void refresh()
  }
  return () => {
    stop()
    unsubscribe?.()
  }
}

// The parent remounts this subscription for each selection, including A → B → A.
export function useProjectActivity(projectId: string, workspace: MapWorkspace | undefined) {
  const [git, setGit] = useState<Source<DevelopmentEvent[]>>(workspace ? 'loading' : 'unavailable')
  const [attempts, setAttempts] = useState<Source<DevelopmentEvent[]>>('unavailable')
  const [map, setMap] = useState<Source<OfflineProjectMapSnapshot>>('unavailable')
  useEffect(() => {
    if (!workspace) {
      return
    }
    const cache = {}
    return pollActivity(
      async () => {
        const events = await readProjectGitEvents(projectId, workspace, cache)
        return events?.filter((e) => e.projectId === projectId) ?? 'unavailable'
      },
      setGit,
      5000
    )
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
    const list = api.listAttempts
    return pollActivity(
      async () => {
        const rows = await list({ projectId, workspaceId })
        return rows.length ? attemptActivity(projectId, workspaceId, rows) : 'unavailable'
      },
      setAttempts,
      30000,
      (stop) => api.onInvalidated(stop)
    )
  }, [projectId, workspace])
  return { git, map, attempts }
}
