import React, { useEffect, useState } from 'react'
import type { OfflineContextHandoffApi } from '../../../../shared/shared-project-context/manual-handoff-ipc'
import type { ProjectStateSnapshot } from '../../../../shared/project-state/project-state'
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
    snapshot: ProjectStateSnapshot
  }>()
  useEffect(() => {
    if (!api || !projectId) {
      return
    }
    let retired = false
    const unsubscribe = api.onRetired(() => {
      retired = true
      setApproval(undefined)
    })
    void api.loadMap(projectId).then(
      (snapshot) => {
        if (!retired && snapshot?.projectId === projectId) {
          setApproval({ api, snapshot })
        }
      },
      () => {
        // An unregistered offline route has the ordinary empty-map behavior.
      }
    )
    return () => {
      retired = true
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
      contextHandoffPreviewApi={current?.api}
      contextHandoffImportApi={current?.api}
    />
  )
}
