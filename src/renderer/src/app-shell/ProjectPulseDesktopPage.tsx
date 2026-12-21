import { useTranslation } from 'react-i18next'
import { useShallow } from 'zustand/react/shallow'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '../store'
import { useHarnessSnapshots } from '../components/harness/map-snapshots'
import { type MapWorkspace, selectedLocalWorkspace } from '../components/project-map/map-workspace'
import ProjectPulsePage from '../components/project-pulse/ProjectPulsePage'
import ReviewQueuePage from '../components/review-queue/ReviewQueuePage'
import { useSelectedImpactProject } from './use-selected-impact-project'
import { harnessActivity } from './project-execution-events'
import { selectProjectReview } from './project-hosted-review'
import { useProjectActivity } from './use-project-activity'

type View = 'activity' | 'review'

function Notice({ selected }: { selected: boolean }) {
  return (
    <main
      role="status"
      className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground"
    >
      {selected
        ? translate(
            'projectActivity.unavailable',
            'Project activity is unavailable for this workspace.'
          )
        : translate('projectActivity.select', 'Select a project to see its activity.')}
    </main>
  )
}

export default function ProjectPulseDesktopPage({ view = 'activity' }: { view?: View }) {
  useTranslation()
  const { projectId, scopeKey, repo, hostId } = useSelectedImpactProject()
  const paired = useAppStore((s) => Boolean(s.settings?.activeRuntimeEnvironmentId))
  const selection = useAppStore((s) => s.activeWorkspaceKey ?? s.activeWorktreeId)
  const workspace = useAppStore(
    useShallow((s) => (hostId === 'local' ? selectedLocalWorkspace(s) : undefined))
  )
  if (!repo || !projectId || hostId !== 'local' || paired || (selection && !workspace)) {
    return <Notice key={scopeKey} selected={Boolean(repo || selection)} />
  }
  return (
    <Activity
      key={JSON.stringify([
        scopeKey,
        workspace?.workspaceId,
        workspace?.instanceId,
        workspace?.root,
        workspace?.harnessTarget
      ])}
      projectId={projectId}
      name={repo.displayName}
      workspace={workspace}
      view={view}
    />
  )
}

function Activity({
  projectId,
  workspace,
  name,
  view
}: {
  projectId: string
  workspace?: MapWorkspace
  name: string
  view: View
}) {
  const review = view === 'review'
  const { git, map, attempts } = useProjectActivity(projectId, workspace)
  const target = workspace?.harnessTarget
  const report = useHarnessSnapshots((rows) =>
    target
      ? rows.find((row) => row.source === 'desktop_snapshot' && row.worktree === target)
      : undefined
  )
  const pr = useAppStore((s) =>
    workspace ? selectProjectReview(s, projectId, workspace.workspaceId) : undefined
  )
  const events = [
    ...(Array.isArray(git) ? git : []),
    ...(Array.isArray(attempts) ? attempts : []),
    ...harnessActivity(projectId, target, report, review),
    ...(pr ? [pr] : [])
  ]
  const snapshot = typeof map === 'object' ? map : undefined
  const tasks = snapshot?.tasks.filter(
    (task) =>
      !review ||
      task.observedSignals.reviewRequested ||
      task.observedSignals.failedTest ||
      task.observedSignals.failedRun
  )
  const blocked = report?.phase === 'blocked'
  const failed = [git, map, attempts].includes('error')
  const loading = [git, map, attempts].includes('loading')
  const available = Array.isArray(git) || snapshot || events.length > 0 || blocked
  if (!loading && !failed && !available) {
    return <Notice selected />
  }
  const state = loading
    ? 'loading'
    : failed && !events.length && !tasks?.length && !blocked
      ? 'error'
      : 'ready'
  const Page = review ? ReviewQueuePage : ProjectPulsePage
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="max-h-40 shrink-0 overflow-auto scrollbar-sleek border-b px-5 py-2 text-xs text-muted-foreground">
        <strong className="text-foreground">{name}</strong>
        {workspace && <span className="ml-2 break-all">{workspace.root}</span>}
        {failed && state === 'ready' && (
          <p role="alert" className="text-destructive">
            {translate('projectActivity.partial', 'Some project activity could not be read.')}
          </p>
        )}
        {blocked && (
          <p role="status">
            {translate('projectActivity.blocked', 'Blocked run')} · {report.run} ·{' '}
            {report.generatedAt}
          </p>
        )}
        {!!tasks?.length && (
          <details open>
            <summary>
              {translate('projectActivity.snapshot', 'Project Map observations')} ({tasks.length})
            </summary>
            {tasks.map((task) => (
              <details key={task.taskNodeId}>
                <summary>
                  {task.taskId} · {task.lifecycle} · {task.lastObservedAt} ·{' '}
                  {translate('projectActivity.failures', 'Failed tests')} {task.testResults.failed}{' '}
                  · {translate('projectActivity.reviews', 'Review requests')}{' '}
                  {task.reviews.requested} · {translate('projectActivity.runs', 'Failed runs')}{' '}
                  {task.runs.filter((run) => run.status === 'failed').length}
                </summary>
                {task.runs.map((run) => (
                  <p key={run.runId}>
                    {run.runId} · {run.status} · {run.agentNodeIds.join(', ')}
                  </p>
                ))}
                <p className="break-all">{task.evidenceRefs.join(' · ')}</p>
              </details>
            ))}
          </details>
        )}
      </div>
      <div className="min-h-0 flex-1">
        <Page
          additionalReviewCount={review ? (tasks?.length ?? 0) + Number(blocked) : 0}
          state={state}
          projectId={projectId}
          events={events}
        />
      </div>
    </div>
  )
}
