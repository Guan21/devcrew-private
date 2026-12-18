import { GitChangeImpact } from './GitChangeImpact'
import type { ArchitectureScan } from './architecture-scan'
import { useAppStore } from '../../store'
import type { AppState } from '../../store/types'
import { findIndexedWorktreeOwner } from '../../lib/worktree-runtime-owner-index'
import { parseWorkspaceKey } from '../../../../shared/workspace-scope'
import { getRepoExecutionHostId } from '../../../../shared/execution-host'
import type { Worktree, WorkspaceLinkedItem } from '../../../../shared/worktree/types'
import { Button } from '../ui/button'
import { STATUS_LABELS, STATUS_COLORS } from '../right-sidebar/status-display'
import { useLanText } from './LanTeamControls'
import { selectedLocalWorkspace } from './map-workspace'

type Props = {
  view: 'activity' | 'progress' | 'architecture'
  scan?: ArchitectureScan
  workspaceId: string
  root: string
  selectedFile?: string
  onOpenFile: (path: string) => void
}

function selectedWorkspace(state: AppState, id: string, root: string) {
  const active = selectedLocalWorkspace(state)
  if (active?.workspaceId !== id || active.root !== root) {
    return null
  }
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    return state.folderWorkspaces.find(
      (folder) =>
        folder.id === scope.folderWorkspaceId &&
        folder.folderPath === root &&
        !folder.connectionId &&
        (!folder.executionHostId || folder.executionHostId === 'local')
    )
  }
  // The Git cache uses a bare workspace ID, so host collisions are ambiguous.
  const owner = findIndexedWorktreeOwner(state.worktreesByRepo, id)
  if (!owner || (owner.hostId && owner.hostId !== 'local') || owner.runtimeOwnerEnvironmentId) {
    return null
  }
  return state.getKnownWorktreeById(id, 'local')
}

function linkedItem(item: WorkspaceLinkedItem) {
  const id =
    item.linearIdentifier || item.jiraIdentifier || (item.type === 'mr' ? '!' : '#') + item.number
  return [item.provider, id, item.title].join(' ')
}

function linkedItems(wt: Worktree) {
  return [
    wt.linkedWorkItem && linkedItem(wt.linkedWorkItem),
    wt.linkedIssue && `GitHub #${wt.linkedIssue}`,
    wt.linkedPR && `GitHub PR #${wt.linkedPR}`,
    wt.linkedGitLabIssue && `GitLab #${wt.linkedGitLabIssue}`,
    wt.linkedGitLabMR && `GitLab !${wt.linkedGitLabMR}`,
    wt.linkedBitbucketPR && `Bitbucket PR #${wt.linkedBitbucketPR}`,
    wt.linkedAzureDevOpsPR && `Azure DevOps PR #${wt.linkedAzureDevOpsPR}`,
    wt.linkedGiteaPR && `Gitea PR #${wt.linkedGiteaPR}`,
    !wt.linkedWorkItem && wt.linkedLinearIssue
  ]
    .filter(Boolean)
    .join(' · ')
}

export function WorkspaceObservations(props: Props) {
  const { workspaceId, root, view, selectedFile, onOpenFile } = props
  const text = useLanText()
  const workspace = useAppStore((s) => selectedWorkspace(s, workspaceId, root))
  const statuses = useAppStore((s) => s.workspaceStatuses)
  const folderRepo = useAppStore((s) =>
    s.repos.some(
      (repo) =>
        repo.id === s.activeRepoId &&
        getRepoExecutionHostId(repo) === 'local' &&
        repo.kind === 'folder'
    )
  )
  const entries = useAppStore((s) => s.gitStatusByWorktree[workspaceId])
  const head = useAppStore((s) => s.gitStatusHeadByWorktree?.[workspaceId])
  const capped = useAppStore((s) => s.gitStatusHugeByWorktree[workspaceId])
  if (!workspace) {
    return null
  }
  if (view === 'progress') {
    const status = statuses.find((item) => item.id === workspace.workspaceStatus)?.label
    const links =
      'folderPath' in workspace
        ? workspace.linkedTask && linkedItem(workspace.linkedTask)
        : linkedItems(workspace)
    return (
      <section className="space-y-1 border-b px-5 py-3 text-sm">
        <h3 className="font-medium">
          {text('Workspace status', '工作区状态')} · {status || text('Not set', '未设置')}
        </h3>
        <p className="break-words text-xs text-muted-foreground">
          {links || text('No linked work items', '未关联工作项')}
        </p>
      </section>
    )
  }
  if (folderRepo || 'folderPath' in workspace) {
    return null
  }
  if (view === 'architecture') {
    return props.scan && entries?.length ? (
      <GitChangeImpact
        key={JSON.stringify([workspaceId, root, head])}
        scan={props.scan}
        entries={entries}
        capped={Boolean(capped)}
        onOpenFile={onOpenFile}
      />
    ) : null
  }
  const changes = selectedFile ? entries?.filter((entry) => entry.path === selectedFile) : entries
  const areas = {
    staged: text('Staged', '已暂存'),
    unstaged: text('Unstaged', '未暂存'),
    untracked: text('Untracked', '未跟踪')
  }
  return (
    <section className="space-y-1 border-b px-5 py-3 text-sm">
      <h3 className="font-medium">
        {text('Cached Git changes', 'Git 变更缓存')}
        {capped && text(' · Partial listing', ' · 仅部分记录')}
      </h3>
      {!changes?.length && (
        <p className="text-xs text-muted-foreground">
          {changes
            ? text('No matching changes in cache', '缓存中无匹配的变更')
            : text('No cached Git status', '暂无 Git 状态缓存')}
        </p>
      )}
      <div className="max-h-40 overflow-auto scrollbar-sleek">
        {changes?.slice(0, 100).map((entry) => (
          <Button
            key={`${entry.area}:${entry.path}`}
            type="button"
            size="xs"
            variant="ghost"
            className="flex w-full justify-start"
            disabled={entry.status === 'deleted' || entry.conflictStatus === 'unresolved'}
            onClick={() => onOpenFile(entry.path)}
          >
            <span style={{ color: STATUS_COLORS[entry.status] }}>
              {STATUS_LABELS[entry.status]}
            </span>
            <span className="truncate font-mono">{entry.path}</span>
            <span className="text-muted-foreground">
              {entry.conflictStatus === 'unresolved' ? text('Conflict', '冲突') : areas[entry.area]}
            </span>
          </Button>
        ))}
      </div>
      {changes && changes.length > 100 && (
        <p className="text-xs text-muted-foreground">
          {text('Showing first 100 entries', '仅显示前 100 条记录')}
        </p>
      )}
    </section>
  )
}
