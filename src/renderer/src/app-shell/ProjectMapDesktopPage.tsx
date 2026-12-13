import { OfflineProjectMapPage } from '../components/project-map/OfflineProjectMapPage'
import { LanTeamPage } from '../components/project-map/LanTeamPage'
import { useLanText } from '../components/project-map/LanTeamControls'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../components/ui/tabs'
import SelectedPrSourcePanel from '../components/project-map/SelectedPrSourcePanel'
import { LocalRunRecordsPanel } from '../components/project-map/LocalRunRecordsPanel'
import { SessionNativeExecutionPanel } from '../components/project-map/SessionNativeExecutionPanel'
import { useSelectedImpactProject } from './use-selected-impact-project'
import type { LanTeamApi } from '../../../shared/lan-team'

export default function ProjectMapDesktopPage(): React.JSX.Element {
  const { repo, projectId, scopeKey, hostId } = useSelectedImpactProject()
  const lan =
    (hostId === 'local' || (!repo && hostId == null)) && window.api?.projectSource?.lanTeam

  // B5b: render an explicit source-disabled evidence panel. The status-only B5a
  // IPC does not deliver facts, credentials, a Main-pinned scope or HEAD.
  // Never derive source truth from renderer's active repository/session.
  const local = (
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
  if (!lan) {
    return local
  }
  return <MapSources key={scopeKey} local={local} lan={lan} />
}

function MapSources({ local, lan }: { local: React.JSX.Element; lan: LanTeamApi }) {
  const text = useLanText()
  return (
    <Tabs defaultValue="local" className="h-full min-h-0 gap-0">
      <TabsList aria-label={text('Map source', '地图来源')} className="mx-5 my-2 shrink-0">
        <TabsTrigger value="local">{text('Local', '本地')}</TabsTrigger>
        <TabsTrigger value="lan">{text('LAN Team', '局域网团队')}</TabsTrigger>
      </TabsList>
      <TabsContent value="local" className="min-h-0">
        {local}
      </TabsContent>
      <TabsContent value="lan" className="min-h-0 overflow-auto scrollbar-sleek">
        <LanTeamPage api={lan} />
      </TabsContent>
    </Tabs>
  )
}
