import { describe, expect, it } from 'vitest'
import type { HostedReviewInfo } from '../../../shared/hosted-review'
import type { AppState } from '../store/types'
import { selectProjectReview } from './project-hosted-review'

const sha = 'a'.repeat(40)
function checkout(name = 'alpha', host = 'github.com') {
  const repo = {
    id: `id-${name}`,
    path: `/projects/${name}`,
    upstream: { owner: 'org', repo: name, host }
  }
  const project = `github:${host === 'github.com' ? '' : `${host}/`}org/${name}`
  const id = `${repo.id}::${repo.path}`
  const tree = {
    id,
    repoId: repo.id,
    path: repo.path,
    branch: 'refs/heads/topic',
    head: sha,
    linkedPR: 7
  }
  const data: HostedReviewInfo = {
    provider: 'github',
    number: 7,
    title: `Review ${name}`,
    state: 'open',
    headSha: sha,
    url: `https://${host}/org/${name}/pull/7`,
    status: 'failure',
    updatedAt: '2026-12-18T12:34:56Z',
    mergeable: 'CONFLICTING',
    reviewDecision: 'CHANGES_REQUESTED'
  }
  const key = `local::${repo.id}::topic`
  const entry = { data, fetchedAt: Date.now(), linkedReviewHintKey: 'github:7' }
  const state = {
    repos: [repo],
    activeRepoId: repo.id,
    activeWorkspaceKey: `worktree:${id}`,
    worktreesByRepo: { [repo.id]: [tree] },
    getKnownWorktreeById: () => tree,
    hostedReviewCache: { [key]: entry }
  } as unknown as AppState
  return {
    state,
    project,
    id,
    data,
    tree,
    repo,
    key,
    entry,
    read: () => selectProjectReview(state, project, id)
  }
}

describe('project hosted review observations', () => {
  it('retains stable snapshots and separates identical branch names and numbers', () => {
    const a = checkout()
    const b = checkout('beta')
    Object.assign(a.state.hostedReviewCache, b.state.hostedReviewCache)
    const event = a.read()
    expect(event).toMatchObject({
      projectId: a.project,
      eventType: 'pull_request.created',
      occurredAt: a.data.updatedAt,
      source: 'hosted-review-cache',
      payload: {
        provider: 'github',
        pullRequestId: '7',
        url: a.data.url,
        title: a.data.title,
        metadata: {
          observation: true,
          state: 'open',
          checksStatus: 'failure',
          mergeable: 'CONFLICTING',
          reviewDecision: 'CHANGES_REQUESTED'
        }
      }
    })
    expect(a.read()).toBe(event)
    expect(b.read()?.eventId).not.toBe(event?.eventId)
    expect(b.read()?.payload).toMatchObject({ url: b.data.url })
    expect(selectProjectReview(a.state, b.project, a.id)).toBeUndefined()
    expect(selectProjectReview(a.state, a.project, b.id)).toBeUndefined()
    a.state.hostedReviewCache[a.key] = {
      ...a.entry,
      data: { ...a.data, state: 'merged', status: 'success' }
    }
    expect(a.read()?.payload.metadata).toMatchObject({ state: 'merged', checksStatus: 'success' })
    delete a.state.hostedReviewCache[a.key]
    expect(a.read()).toBeUndefined()
  })
  it('keeps enterprise host and port and accepts a proven branch lookup after unlink', () => {
    const c = checkout('alpha', 'github.company.test:8443')
    Object.assign(c.tree, { linkedPR: null })
    expect(c.read()).toBeUndefined()
    Object.assign(c.entry, { branchLookupGitHubPRNumber: 7 })
    expect(c.read()?.payload).toMatchObject({ url: c.data.url })
    Object.assign(c.tree, { suppressedGitHubPR: 7 })
    expect(c.read()).toBeUndefined()
  })
  it('requires a verified GitLab host and subgroup path for a merge request', () => {
    const c = checkout()
    const canonicalKey = 'gitlab.example.org/team/core/alpha'
    const project = `git:${canonicalKey}`
    Object.assign(c.repo, {
      upstream: null,
      gitRemoteIdentity: {
        canonicalKey,
        remoteName: 'origin',
        remoteUrl: `https://${canonicalKey}.git`
      }
    })
    Object.assign(c.tree, { linkedPR: null, linkedGitLabMR: 7 })
    Object.assign(c.data, {
      provider: 'gitlab',
      url: `https://${canonicalKey}/-/merge_requests/7`
    })
    c.entry.linkedReviewHintKey = 'gitlab:7'
    expect(selectProjectReview(c.state, project, c.id)?.payload).toMatchObject({
      provider: 'gitlab',
      url: c.data.url
    })
    c.data.url = 'https://gitlab.example.org/other/core/alpha/-/merge_requests/7'
    expect(selectProjectReview(c.state, project, c.id)).toBeUndefined()
  })
  it('refuses stale project ids and a newer different Git status HEAD', () => {
    const c = checkout()
    Object.assign(c.tree, { projectId: 'github:org/beta' })
    expect(c.read()).toBeUndefined()
    Object.assign(c.tree, { projectId: c.project })
    expect(c.read()).toBeDefined()
    c.state.gitStatusHeadByWorktree = { [c.id]: 'b'.repeat(40) }
    expect(c.read()).toBeUndefined()
  })
  it.each([
    { url: 'http://github.com/org/alpha/pull/7' },
    { url: 'https://github.com.evil.test/org/alpha/pull/7' },
    { url: 'https://github.com/org/beta/pull/7' },
    { url: 'https://github.com/org/alpha/pull/8' },
    { url: 'https://user@github.com/org/alpha/pull/7' },
    { url: 'https://github.com/org/alpha/pull/7?secret=1' },
    { githubRepository: { owner: 'org', repo: 'beta' } },
    { headSha: 'b'.repeat(40) },
    { headSha: undefined },
    { provider: 'unsupported' },
    { updatedAt: 'invalid' },
    { number: 8 }
  ])('rejects unverified review %o', (patch) => {
    const c = checkout()
    Object.assign(c.data, patch)
    expect(c.read()).toBeUndefined()
  })
  it('never trusts icon-only, detached, conflicting, remote or stale selections', () => {
    for (const patch of [
      { branch: '' },
      { linkedPR: 8 },
      { linkedGitLabMR: 7 },
      { hostId: 'ssh:machine' },
      { runtimeOwnerEnvironmentId: 'remote' }
    ]) {
      const c = checkout()
      Object.assign(c.tree, patch)
      expect(c.read()).toBeUndefined()
    }
    const c = checkout()
    c.entry.linkedReviewHintKey = 'github:8'
    expect(c.read()).toBeUndefined()
    c.entry.linkedReviewHintKey = 'github:7'
    c.state.activeWorkspaceKey = 'folder:other'
    expect(c.read()).toBeUndefined()
    c.state.activeWorkspaceKey = `worktree:${c.id}`
    Object.assign(c.repo, {
      upstream: null,
      repoIcon: { type: 'image', source: 'github', label: 'org/alpha' }
    })
    expect(c.read()).toBeUndefined()
  })
})
