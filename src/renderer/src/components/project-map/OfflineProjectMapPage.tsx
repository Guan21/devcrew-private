import React, { useEffect, useState } from 'react'
import type {
  OfflineContextHandoffApi,
  OfflineProjectMapSnapshot
} from '../../../../shared/shared-project-context/manual-handoff-ipc'
import ProjectMapPage from './ProjectMapPage'

export function OfflineProjectMapPage({
  repositoryId,
  projectId,
  api
}: {
  repositoryId?: string
  projectId?: string
  api?: OfflineContextHandoffApi
}): React.JSX.Element {
  const [approval, setApproval] = useState<{
    api: OfflineContextHandoffApi
    snapshot: OfflineProjectMapSnapshot
    live?: boolean
  }>()
  useEffect(() => {
    if (!api || !projectId) {
      return
    }
    let retired = false
    let live = false
    const unsubscribe = api.onRetired(() => {
      retired = true
      setApproval(undefined)
    })
    const unwatch = api.watchMap?.(projectId, (snapshot) => {
      if (!retired) {
        live = true
        setApproval(snapshot?.projectId === projectId ? { api, snapshot, live: true } : undefined)
      }
    })
    void api.loadMap(projectId).then(
      (snapshot) => {
        if (!retired && !live && snapshot?.projectId === projectId) {
          setApproval({ api, snapshot })
        }
      },
      () => {
        // An unregistered offline route has the ordinary empty-map behavior.
      }
    )
    return () => {
      retired = true
      unwatch?.()
      unsubscribe()
    }
  }, [api, projectId])

  const current =
    approval?.api === api && approval?.snapshot.projectId === projectId ? approval : undefined
  return (
    <ProjectMapPage
      projectId={current ? projectId : repositoryId}
      impactDeliveryProjectId={projectId}
      snapshot={current?.snapshot}
      impactSignals={current?.snapshot.impactSignals}
      contextHandoffPreviewApi={current?.live ? undefined : current?.api}
      contextHandoffImportApi={current?.live ? undefined : current?.api}
    />
  )
}
