import {
  parseDevelopmentEvent,
  type DevelopmentEvent
} from '../../../shared/development-event-schema'
import { getRepoExecutionHostId } from '../../../shared/execution-host'
import { normalizeGitRemoteUrl } from '../../../shared/git-remote-identity'
import { githubRepoIdentityKey } from '../../../shared/github/repository-identity-key'
import type { HostedReviewInfo } from '../../../shared/hosted-review'
import {
  getProjectProviderIdentity,
  getProjectIdForProviderIdentity
} from '../../../shared/project-host-setup-projection'
import type { Repo } from '../../../shared/repo-types'
import { getActiveSidebarWorkspaceId } from '../../../shared/workspace-scope'
import { getWorktreeCardPrDisplay } from '../components/sidebar/worktree-card-pr-display'
import { getWorktreeGitIdentityDisplay } from '../lib/worktree-git-identity-display'
import { findIndexedWorktreeOwner } from '../lib/worktree-runtime-owner-index'
import {
  getHostedReviewCacheKey,
  linkedReviewHintKey
} from '../store/slices/hosted-review-cache-identity'
import type { AppState } from '../store/types'

function matchesRepository(repo: Repo, projectId: string, review: HostedReviewInfo): boolean {
  const { upstream, gitRemoteIdentity } = repo
  // Project icons may carry a stale slug. They cannot establish review ownership.
  const identity = getProjectProviderIdentity({ upstream, gitRemoteIdentity })
  const url = URL.parse(review.url)
  if (
    !url ||
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.href !== review.url ||
    url.search ||
    url.hash
  ) {
    return false
  }
  if (review.provider === 'github' && identity) {
    return (
      getProjectIdForProviderIdentity(identity) === projectId &&
      (!review.githubRepository ||
        githubRepoIdentityKey(review.githubRepository) === githubRepoIdentityKey(identity)) &&
      url.host === (identity.host || 'github.com').toLowerCase() &&
      url.pathname.toLowerCase() ===
        `/${identity.owner}/${identity.repo}/pull/${review.number}`.toLowerCase()
    )
  }
  if (review.provider !== 'gitlab' || identity || !gitRemoteIdentity) {
    return false
  }
  const { canonicalKey, remoteUrl } = gitRemoteIdentity
  const remote = URL.parse(remoteUrl)
  // The neutral Git key omits HTTP ports. Don't infer a web endpoint for a custom port.
  return (
    !remote?.port &&
    !url.port &&
    normalizeGitRemoteUrl(remoteUrl) === canonicalKey &&
    projectId === `git:${canonicalKey}` &&
    review.url === `https://${canonicalKey}/-/merge_requests/${review.number}`
  )
}

const observations = new WeakMap<HostedReviewInfo, DevelopmentEvent>()

export function selectProjectReview(
  state: AppState,
  projectId: string,
  workspaceId: string
): DevelopmentEvent | undefined {
  if (
    state.settings?.activeRuntimeEnvironmentId ||
    (state.activeWorkspaceExecutionHostId && state.activeWorkspaceExecutionHostId !== 'local') ||
    getActiveSidebarWorkspaceId(state.activeWorkspaceKey, state.activeWorktreeId) !== workspaceId
  ) {
    return
  }
  const tree = state.getKnownWorktreeById(workspaceId, 'local')
  if (
    !tree ||
    tree.id !== workspaceId ||
    tree.repoId !== state.activeRepoId ||
    (tree.projectId !== undefined && tree.projectId !== projectId) ||
    (tree.projectHostSetupId !== undefined && tree.projectHostSetupId !== tree.repoId) ||
    tree.runtimeOwnerEnvironmentId ||
    (tree.hostId && tree.hostId !== 'local') ||
    findIndexedWorktreeOwner(state.worktreesByRepo, workspaceId) !== tree
  ) {
    return
  }
  const repo = state.repos.find(
    (row) => row.id === tree.repoId && getRepoExecutionHostId(row) === 'local'
  )
  const branch = getWorktreeGitIdentityDisplay(tree)
  if (!repo || repo.kind === 'folder' || repo.connectionId || branch?.kind !== 'branch') {
    return
  }
  const key = getHostedReviewCacheKey(
    repo.path,
    branch.branchName,
    state.settings,
    repo.id,
    repo.connectionId,
    repo.executionHostId,
    true
  )
  const statusHead = state.gitStatusHeadByWorktree?.[workspaceId]
  const entry = state.hostedReviewCache?.[key]
  const review = entry?.data
  if (
    !review ||
    !Number.isSafeInteger(review.number) ||
    review.number <= 0 ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(tree.head) ||
    review.headSha !== tree.head ||
    (statusHead !== undefined && statusHead !== tree.head) ||
    !matchesRepository(repo, projectId, review)
  ) {
    return
  }

  const hints = linkedReviewHintKey({
    linkedGitHubPR: tree.linkedPR,
    linkedGitLabMR: tree.linkedGitLabMR,
    linkedBitbucketPR: tree.linkedBitbucketPR,
    linkedAzureDevOpsPR: tree.linkedAzureDevOpsPR,
    linkedGiteaPR: tree.linkedGiteaPR
  })
  const expected = `${review.provider}:${review.number}`
  if (
    (hints && hints !== expected) ||
    (entry.linkedReviewHintKey && entry.linkedReviewHintKey !== expected) ||
    getWorktreeCardPrDisplay(
      review,
      tree.linkedPR ?? null,
      tree.linkedGitLabMR,
      tree.linkedBitbucketPR,
      tree.linkedAzureDevOpsPR,
      tree.linkedGiteaPR,
      {
        reviewHintKey: entry.linkedReviewHintKey,
        branchLookupGitHubPRNumber: entry.branchLookupGitHubPRNumber,
        suppressedGitHubPR: tree.suppressedGitHubPR
      }
    ) !== review
  ) {
    return
  }

  const previous = observations.get(review)
  if (previous?.projectId === projectId) {
    return previous
  }
  const source = 'hosted-review-cache'
  const result = parseDevelopmentEvent({
    version: 1,
    projectId,
    source,
    actor: { type: 'system', id: review.provider },
    eventId: JSON.stringify([source, projectId, review.provider, review.number]),
    eventType: 'pull_request.created',
    occurredAt: review.updatedAt,
    payload: {
      provider: review.provider,
      pullRequestId: String(review.number),
      url: review.url,
      title: review.title,
      metadata: {
        observation: true,
        state: review.state,
        reviewDecision: review.reviewDecision ?? null,
        checksStatus: review.status,
        mergeable: review.mergeable
      }
    }
  })
  if (result.ok) {
    observations.set(review, result.value)
    return result.value
  }
  return undefined
}
