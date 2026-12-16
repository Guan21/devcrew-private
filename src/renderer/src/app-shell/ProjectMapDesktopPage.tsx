import { FolderPlus, PanelsTopLeft, UserRound, UsersRound } from 'lucide-react'
import { useShallow } from 'zustand/react/shallow'
import {
  type MapWorkspace,
  nestedWorkspacePaths,
  selectedLocalWorkspace
} from '../components/project-map/map-workspace'
import { useAppStore } from '../store'
import { Button } from '../components/ui/button'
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
  const workspace = useAppStore(
    useShallow((state) => (hostId === 'local' ? selectedLocalWorkspace(state) : undefined))
  )
  const excludePaths = useAppStore(
    useShallow((state) => (workspace ? nestedWorkspacePaths(state, workspace) : []))
  )
  const mapKey = JSON.stringify([
    scopeKey,
    workspace?.workspaceId,
    workspace?.instanceId,
    workspace?.root,
    excludePaths
  ])
  const activeWorkspace = useAppStore((s) => s.activeWorkspaceKey ?? s.activeWorktreeId)
  const paired = useAppStore((s) => Boolean(s.settings?.activeRuntimeEnvironmentId))
  const modeKey = JSON.stringify([
    scopeKey,
    activeWorkspace,
    workspace?.instanceId,
    workspace?.root
  ])
  const lan =
    !paired &&
    (hostId === 'local' || (!repo && hostId == null)) &&
    window.api?.projectSource?.lanTeam

  // B5b: render an explicit source-disabled evidence panel. The status-only B5a
  // IPC does not deliver facts, credentials, a Main-pinned scope or HEAD.
  // Never derive source truth from renderer's active repository/session.
  const local = (
    <div className="flex h-full min-h-0 flex-col overflow-auto scrollbar-sleek">
      <div className="min-h-160 shrink-0 grow">
        <OfflineProjectMapPage
          key={mapKey}
          workspace={workspace && { ...workspace, excludePaths }}
          repositoryId={repo?.id}
          projectId={projectId}
          api={window.api?.projectSource?.offlineContext}
        />
      </div>
      <SelectedPrSourcePanel state={{ status: 'disabled' }} />
      {projectId && hostId === 'local' && (
        <SessionNativeExecutionPanel key={`native-${scopeKey}`} projectId={projectId} />
      )}
      {projectId && hostId === 'local' && (
        <LocalRunRecordsPanel key={scopeKey} projectId={projectId} />
      )}
    </div>
  )
  if (!lan) {
    return local
  }
  return (
    <WorkModes
      key={modeKey}
      workspace={workspace}
      personal={local}
      lan={lan}
      nativePanel={Boolean(projectId && hostId === 'local' && window.api?.sessionNativeExecution)}
    />
  )
}

function WorkModes({
  workspace,
  personal,
  lan,
  nativePanel
}: {
  workspace?: MapWorkspace
  personal: React.JSX.Element
  lan: LanTeamApi
  nativePanel: boolean
}) {
  const text = useLanText()
  const hasWorkspace = useAppStore((state) =>
    Boolean(state.activeWorkspaceKey ?? state.activeWorktreeId)
  )
  const setActiveView = useAppStore((state) => state.setActiveView)
  const openModal = useAppStore((state) => state.openModal)
  return (
    <Tabs defaultValue="personal" activationMode="manual" className="h-full min-h-0 gap-0">
      <TabsList aria-label={text('Work mode', '工作模式')} className="mx-5 my-2 shrink-0">
        <TabsTrigger value="personal">
          <UserRound aria-hidden="true" />
          {text('Personal', '个人')}
        </TabsTrigger>
        <TabsTrigger value="team">
          <UsersRound aria-hidden="true" />
          {text('Team', '多人团队')}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="personal" className="flex min-h-0 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-5 pb-3">
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <p className="text-sm font-medium">
              {text('Your agents and projects', '我的 Agent 与项目')}
            </p>
            <p className="text-xs text-muted-foreground">
              {text(
                'Your sessions and files stay private. Existing LAN connections stay active until paused in Team.',
                '会话和文件不会通过团队共享。已有连接会保留，可在多人团队中暂停。'
              )}
            </p>
            {nativePanel && (
              <p className="text-xs text-muted-foreground">
                {text(
                  'Switching to Team revokes temporary native execution access.',
                  '切换到多人团队会撤销当前临时原生执行授权。'
                )}
              </p>
            )}
          </div>
          {hasWorkspace ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setActiveView('terminal')}
            >
              <PanelsTopLeft aria-hidden="true" />
              {text('Open workspace', '打开工作区')}
            </Button>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => openModal('add-repo')}>
              <FolderPlus aria-hidden="true" />
              {text('Add project', '添加项目')}
            </Button>
          )}
        </div>
        <div className="min-h-0 flex-1">{personal}</div>
      </TabsContent>
      <TabsContent value="team" className="min-h-0 overflow-auto scrollbar-sleek">
        <LanTeamPage api={lan} workspace={workspace} />
      </TabsContent>
    </Tabs>
  )
}
