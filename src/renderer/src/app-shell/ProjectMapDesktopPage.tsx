import { OfflineProjectMapPage } from '../components/project-map/OfflineProjectMapPage'
import SelectedPrSourcePanel from '../components/project-map/SelectedPrSourcePanel'
import { LocalRunRecordsPanel } from '../components/project-map/LocalRunRecordsPanel'
import { SessionNativeExecutionPanel } from '../components/project-map/SessionNativeExecutionPanel'
import { useSelectedImpactProject } from './use-selected-impact-project'

export default function ProjectMapDesktopPage(): React.JSX.Element {
  const { repo, projectId, scopeKey, hostId } = useSelectedImpactProject()

  // B5b: render an explicit source-disabled evidence panel. The status-only B5a
  // IPC does not deliver facts, credentials, a Main-pinned scope or HEAD.
  // Never derive source truth from renderer's active repository/session.
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      <SelectedPrSourcePanel state={{ status: 'disabled' }} />
      {projectId && hostId === 'local' && (
        <SessionNativeExecutionPanel key={`native-${scopeKey}`} projectId={projectId} />
      )}
      {projectId && hostId === 'local' && (
        <LocalRunRecordsPanel key={scopeKey} projectId={projectId} />
      )}
      <div className="min-h-0 flex-1">
        <OfflineProjectMapPage
          key={scopeKey}
          repositoryId={repo?.id}
          projectId={projectId}
          api={window.api?.projectSource?.offlineContext}
        />
      </div>
    </div>
  )
}
