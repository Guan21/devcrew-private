import { ContractActivity } from './ContractActivity'
import type { ContractEvent } from './contract-snapshot'
import { useState, type ComponentProps } from 'react'
import { Activity, ChartNoAxesColumn, ListChecks, Network } from 'lucide-react'
import { Button } from '../ui/button'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '../ui/tabs'
import ProjectMapPage from './ProjectMapPage'
import { useLanText } from './LanTeamControls'
import { ArchitectureMap } from './ArchitectureMap'
import { useHarnessSnapshots } from '../harness/map-snapshots'
import { HarnessObservations } from './HarnessObservations'
import { LocalTestReport } from './LocalTestReport'
import { ObservationMaps } from './ObservationMaps'
import { WorkspaceObservations } from './WorkspaceObservations'
import type { MapWorkspace } from './map-workspace'

export type TeamView = 'activity' | 'progress' | 'tasks'
type View = 'architecture' | TeamView
type Props = ComponentProps<typeof ProjectMapPage> & {
  workspace?: MapWorkspace
  initialTeamView?: TeamView
  onTeamViewChange?: (view: TeamView) => void
}

export function ProjectMapViews({ workspace, initialTeamView, onTeamViewChange, ...props }: Props) {
  const text = useLanText()
  const [view, selectView] = useState<View>(
    workspace ? 'architecture' : (initialTeamView ?? 'tasks')
  )
  function setView(next: View) {
    selectView(next)
    if (!workspace && next !== 'architecture') {
      onTeamViewChange?.(next)
    }
  }
  const [events, recordEvents] = useState<ContractEvent[]>([])
  const [file, setFile] = useState<string>()
  const [filter, setFilter] = useState<string>()
  const [task, setTask] = useState<string>()
  const report = useHarnessSnapshots((rows) =>
    workspace?.harnessTarget
      ? rows.find((row) => row.worktree === workspace.harnessTarget)
      : undefined
  )
  const snapshot =
    (!props.projectId || props.snapshot?.projectId === props.projectId) &&
    (!props.state || props.state === 'ready')
      ? props.snapshot
      : undefined
  if (!workspace && !snapshot) {
    return <ProjectMapPage {...props} />
  }
  const openFile = workspace
    ? (path: string) => {
        setFile(path)
        setFilter(undefined)
        setView('architecture')
      }
    : undefined
  return (
    <Tabs
      className="h-full min-h-0"
      activationMode="manual"
      value={view}
      onValueChange={(value) => {
        if (value === 'tasks') {
          setTask(undefined)
        }
        setView(value as View)
      }}
    >
      <div className="shrink-0 overflow-x-auto px-5 pt-2 scrollbar-sleek">
        <TabsList aria-label={text('Project views', '项目视图')} variant="line">
          {workspace && (
            <TabsTrigger value="architecture">
              <Network aria-hidden="true" />
              {text('Architecture', '架构')}
            </TabsTrigger>
          )}
          <TabsTrigger value="activity">
            <Activity aria-hidden="true" />
            {text('Activity', '活动')}
          </TabsTrigger>
          <TabsTrigger value="progress">
            <ChartNoAxesColumn aria-hidden="true" />
            {text('Progress', '进度')}
          </TabsTrigger>
          <TabsTrigger value="tasks">
            <ListChecks aria-hidden="true" />
            {text('Task evidence', '任务证据')}
          </TabsTrigger>
        </TabsList>
      </div>
      {workspace && openFile && (
        <TabsContent
          value="architecture"
          forceMount
          hidden={view !== 'architecture'}
          className="min-h-0 overflow-auto scrollbar-sleek"
        >
          <ArchitectureMap
            onContracts={recordEvents}
            renderChanges={(scan) => (
              <WorkspaceObservations
                {...workspace}
                view="architecture"
                scan={scan}
                onOpenFile={openFile}
              />
            )}
            root={workspace.root}
            excludePaths={workspace.excludePaths}
            file={file}
            onOpenFile={openFile}
            onExplore={(next, path) => {
              setFile(path)
              setFilter(path)
              setView(next)
            }}
          />
        </TabsContent>
      )}
      {(['activity', 'progress'] as const).map((name) => (
        <TabsContent key={name} value={name} className="min-h-0 overflow-auto scrollbar-sleek">
          {filter && (
            <Button
              className="mx-5 mt-2"
              size="sm"
              variant="secondary"
              onClick={() => setFilter(undefined)}
            >
              {text('Clear file filter', '清除文件筛选')}
            </Button>
          )}
          {workspace && openFile && (
            <WorkspaceObservations
              {...workspace}
              view={name}
              selectedFile={filter}
              onOpenFile={openFile}
            />
          )}
          {workspace && openFile && name === 'activity' && (
            <ContractActivity events={events} filter={filter} open={openFile} />
          )}
          {workspace && !filter && name === 'progress' && view === 'progress' && (
            <LocalTestReport
              key={JSON.stringify([workspace.workspaceId, workspace.root, workspace.instanceId])}
            />
          )}
          {report && !filter && (
            <HarnessObservations
              report={report}
              view={name}
              onEvidence={() => {
                setTask(undefined)
                setView('tasks')
              }}
            />
          )}
          {(!report || filter || snapshot) &&
            (name !== 'activity' || !events.length || snapshot || filter) && (
              <ObservationMaps
                view={name}
                snapshot={snapshot}
                selectedFile={filter}
                onOpenFile={openFile}
                onSelectTask={(taskId) => {
                  setTask(taskId)
                  setView('tasks')
                }}
              />
            )}
        </TabsContent>
      ))}
      <TabsContent value="tasks" className="min-h-0 overflow-auto scrollbar-sleek">
        {report && !task && <HarnessObservations report={report} view="tasks" />}
        <ProjectMapPage {...props} initialTaskId={task} />
      </TabsContent>
    </Tabs>
  )
}
