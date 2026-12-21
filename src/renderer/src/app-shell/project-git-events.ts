import {
  assertDevelopmentEvent,
  type DevelopmentEvent
} from '../../../shared/development-event-schema'
import type { GitHistoryResult } from '../../../shared/git-history'
import type { GitConflictKind } from '../../../shared/git-status-types'
import { splitWorktreeIdForFilesystem } from '../../../shared/worktree/id'
import type { MapWorkspace } from '../components/project-map/map-workspace'
import { getRuntimeGitHistory, getRuntimeGitStatus } from '../runtime/runtime-git-status-client'

// Unmerged entries' status is only an icon fallback. The conflict kind records what changed.
const conflictChange = {
  both_modified: 'modified',
  both_added: 'added',
  both_deleted: 'deleted',
  added_by_us: 'added',
  added_by_them: 'added',
  deleted_by_us: 'deleted',
  deleted_by_them: 'deleted'
} as const satisfies Record<GitConflictKind, string>

export type GitHistoryCache = {
  current?: { key: string; commits: readonly DevelopmentEvent[] }
}

function projectCommits(
  projectId: string,
  head: string,
  { items, limit, hasMore }: GitHistoryResult
) {
  const ids = new Set(items.map((item) => item.id))
  // The existing reader returns [] for HEAD errors and skips malformed log rows.
  if (
    head !== (items[0]?.id ?? '(initial)') ||
    ids.size !== items.length ||
    (hasMore
      ? items.length !== limit
      : items.some((item) => item.parentIds.some((id) => !ids.has(id))))
  ) {
    throw new Error('Incomplete or inconsistent Git history')
  }
  return items.map(({ id, timestamp, subject }) => {
    if (typeof timestamp !== 'number' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(id)) {
      throw new Error('Invalid Git history record')
    }
    return assertDevelopmentEvent({
      version: 1,
      projectId,
      actor: { type: 'system', id: 'Git' },
      source: 'git-history',
      eventId: JSON.stringify(['git-history', projectId, id]),
      eventType: 'commit.created',
      occurredAt: new Date(timestamp).toISOString(),
      payload: { sha: id, message: subject }
    })
  })
}

export async function readProjectGitEvents(
  projectId: string,
  workspace: MapWorkspace,
  cache: GitHistoryCache = {}
): Promise<DevelopmentEvent[] | null> {
  const { workspaceId, root, instanceId } = workspace
  const parsed = splitWorktreeIdForFilesystem(workspaceId)
  if (
    !parsed?.repoId ||
    parsed.worktreePath !== root ||
    !window.api?.git?.history ||
    !window.api.git.status
  ) {
    return null
  }

  const context = { settings: null, worktreeId: workspaceId, worktreePath: root }
  const status = await getRuntimeGitStatus(context, {
    admissionTier: 'background',
    includeLineStats: false
  })
  // Local status-read.ts only includes upstreamStatus after the Git status stream succeeds.
  if (!status.head || !status.upstreamStatus || status.didHitLimit) {
    throw new Error('Incomplete Git status')
  }

  const occurredAt = new Date().toISOString()
  const key = JSON.stringify([projectId, workspaceId, instanceId, status.head])
  if (cache.current?.key !== key) {
    const commits = projectCommits(projectId, status.head, await getRuntimeGitHistory(context))
    cache.current = { key, commits }
  }
  const events = [...cache.current.commits]
  for (const { conflictStatus, conflictKind, path } of status.entries) {
    if (conflictStatus !== 'unresolved') {
      continue
    }
    if (
      !conflictKind ||
      path.trim() !== path ||
      !path.isWellFormed() ||
      /[\p{Cc}\p{Cf}]/u.test(path)
    ) {
      throw new Error('Unrepresentable Git conflict')
    }
    events.push(
      assertDevelopmentEvent({
        version: 1,
        projectId,
        actor: { type: 'system', id: 'Git' },
        source: 'local-git-status',
        eventId: JSON.stringify(['local-git-status', projectId, parsed.repoId, instanceId, path]),
        eventType: 'file.changed',
        occurredAt,
        payload: {
          path,
          changeType: conflictChange[conflictKind],
          metadata: { conflicted: true, observation: true, conflictKind }
        }
      })
    )
  }
  return events
}
