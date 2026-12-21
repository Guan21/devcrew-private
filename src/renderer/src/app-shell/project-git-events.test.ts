import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getRepoMainWorktreeId } from '../../../shared/worktree/id'
import { readProjectGitEvents } from './project-git-events'

const history = vi.fn()
const status = vi.fn()
function checkout(id: string, root: string) {
  return { workspaceId: getRepoMainWorktreeId({ id, path: root }), root }
}
const a = checkout('repo-a', '/projects/a')
const b = checkout('repo-b', 'D:\\projects\\b')
const upstreamStatus = { hasUpstream: false, ahead: 0, behind: 0 }
const commit = {
  parentIds: [],
  id: '4'.repeat(40),
  timestamp: Date.UTC(2026, 0, 15),
  subject: 'Align the input labels',
  message: 'Align the input labels\n\nPrivate body',
  authorEmail: 'private@example.org'
}

describe('selected local Git history', () => {
  beforeEach(() => {
    vi.stubGlobal('window', { api: { git: { history, status } } })
    status.mockResolvedValue({ entries: [], upstreamStatus, head: commit.id })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.resetAllMocks()
  })

  it('reads the selected checkout and scopes a shared commit independently per project', async () => {
    history.mockResolvedValue({ items: [commit] })
    const first = await readProjectGitEvents('a', a)
    const second = await readProjectGitEvents('b', b)
    expect(history).toHaveBeenNthCalledWith(1, expect.objectContaining({ worktreePath: a.root }))
    expect(history).toHaveBeenNthCalledWith(2, expect.objectContaining({ worktreePath: b.root }))
    expect(first).toEqual([
      {
        version: 1,
        projectId: 'a',
        eventId: expect.any(String),
        eventType: 'commit.created',
        occurredAt: '2026-01-15T00:00:00.000Z',
        actor: { type: 'system', id: 'Git' },
        source: 'git-history',
        payload: { sha: commit.id, message: commit.subject }
      }
    ])
    expect(second?.[0]?.projectId).toBe('b')
    expect(second?.[0]?.eventId).not.toBe(first?.[0]?.eventId)
    expect(status).toHaveBeenCalledWith(
      expect.objectContaining({
        worktreePath: a.root,
        includeLineStats: false,
        admissionTier: 'background'
      })
    )
  })

  it('only reports an empty history for a confirmed unborn branch', async () => {
    history.mockResolvedValue({ items: [] })
    status.mockResolvedValueOnce({ entries: [], upstreamStatus, head: '(initial)' })
    await expect(readProjectGitEvents('a', a)).resolves.toEqual([])
    await expect(readProjectGitEvents('a', a)).rejects.toThrow()
  })

  it('propagates read errors from both the history and status paths', async () => {
    history.mockRejectedValueOnce(new Error('denied')).mockResolvedValueOnce({ items: [] })
    status
      .mockResolvedValueOnce({ entries: [], upstreamStatus, head: commit.id })
      .mockRejectedValueOnce(new Error('forbidden'))
    await expect(readProjectGitEvents('a', a)).rejects.toThrow('denied')
    await expect(readProjectGitEvents('a', a)).rejects.toThrow('forbidden')
  })

  it('never substitutes wall clock time for a missing timestamp', async () => {
    history.mockResolvedValue({ items: [{ ...commit, timestamp: undefined }] })
    await expect(readProjectGitEvents('a', a)).rejects.toThrow()
  })

  it('refuses folder or mismatched workspaces and unavailable bridges', async () => {
    await expect(readProjectGitEvents('a', { ...a, workspaceId: 'folder:a' })).resolves.toBeNull()
    await expect(readProjectGitEvents('a', { ...a, root: b.root })).resolves.toBeNull()
    expect(history).not.toHaveBeenCalled()
    vi.stubGlobal('window', { api: {} })
    await expect(readProjectGitEvents('a', a)).resolves.toBeNull()
  })

  it('shows a currently unmerged path, without inventing a task or persisting the observation', async () => {
    history.mockResolvedValue({ items: [commit] })
    const conflict = {
      path: 'src/both.ts',
      status: 'modified',
      conflictStatus: 'unresolved',
      conflictKind: 'both_added'
    }
    status.mockResolvedValueOnce({
      upstreamStatus,
      head: commit.id,
      entries: [
        conflict,
        { ...conflict, path: 'resolved.ts', conflictStatus: 'resolved_locally' },
        { path: 'ordinary.ts', status: 'modified' }
      ]
    })
    const start = Date.now()
    const events = await readProjectGitEvents('a', a)
    expect(events).toHaveLength(2)
    const observation = events?.find((event) => event.eventType === 'file.changed')
    expect(observation).toMatchObject({
      projectId: 'a',
      source: 'local-git-status',
      payload: {
        path: 'src/both.ts',
        changeType: 'added',
        metadata: { observation: true, conflicted: true, conflictKind: 'both_added' }
      }
    })
    expect(observation).not.toHaveProperty('taskId')
    expect(observation).not.toHaveProperty('sessionId')
    expect(Date.parse(observation!.occurredAt)).toBeGreaterThanOrEqual(start)
    expect(Date.parse(observation!.occurredAt)).toBeLessThanOrEqual(Date.now())
    expect(await readProjectGitEvents('a', a)).toHaveLength(1)
  })

  it('timestamps an observation when status arrives even if history is slow', async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(1000)
      status.mockResolvedValueOnce({
        upstreamStatus,
        head: commit.id,
        entries: [
          { path: 'conflict.ts', conflictStatus: 'unresolved', conflictKind: 'both_deleted' }
        ]
      })
      history.mockImplementationOnce(() => {
        vi.setSystemTime(8000)
        return { items: [commit] }
      })
      const events = await readProjectGitEvents('a', a)
      expect(events?.find((event) => event.eventType === 'file.changed')).toMatchObject({
        occurredAt: new Date(1000).toISOString(),
        payload: { changeType: 'deleted' }
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('rejects an unreadable, truncated or changing checkout instead of mixing observations', async () => {
    history.mockResolvedValue({ items: [commit] })
    status
      .mockResolvedValueOnce({ entries: [] })
      .mockResolvedValueOnce({ entries: [], upstreamStatus, head: commit.id, didHitLimit: true })
      .mockResolvedValueOnce({ entries: [], upstreamStatus, head: 'a'.repeat(40) })
    await expect(readProjectGitEvents('a', a)).rejects.toThrow()
    await expect(readProjectGitEvents('a', a)).rejects.toThrow()
    await expect(readProjectGitEvents('a', a)).rejects.toThrow()
  })

  it('only reuses history in one checkout incarnation with the same verified HEAD', async () => {
    const cache = {}
    history.mockResolvedValue({ items: [commit] })
    const tree = { ...a, instanceId: 'first' }
    const first = await readProjectGitEvents('a', tree, cache)
    status.mockResolvedValueOnce({
      upstreamStatus,
      head: commit.id,
      entries: [{ path: 'new.ts', conflictStatus: 'unresolved', conflictKind: 'both_modified' }]
    })
    expect(await readProjectGitEvents('a', tree, cache)).toHaveLength(2)
    expect(first).toHaveLength(1)
    expect(await readProjectGitEvents('a', tree, cache)).toHaveLength(1)
    expect(history).toHaveBeenCalledTimes(1)
    expect(status).toHaveBeenCalledTimes(3)
    await readProjectGitEvents('a', { ...a, instanceId: 'second' }, cache)
    await readProjectGitEvents('a', b, cache)
    await readProjectGitEvents('b', b, cache)
    expect(history).toHaveBeenCalledTimes(4)
    const next = { ...commit, id: 'b'.repeat(40) }
    status.mockResolvedValueOnce({ upstreamStatus, head: next.id, entries: [] })
    history.mockResolvedValueOnce({ items: [next, commit] })
    expect(await readProjectGitEvents('b', b, cache)).toHaveLength(2)
    expect(history).toHaveBeenCalledTimes(5)
    status.mockRejectedValueOnce(new Error('revoked'))
    await expect(readProjectGitEvents('b', b, cache)).rejects.toThrow('revoked')
  })

  it('rejects partial reads and never caches an incomplete page', async () => {
    const cache = {}
    status.mockResolvedValueOnce({ entries: [], head: commit.id })
    await expect(readProjectGitEvents('a', a, cache)).rejects.toThrow()
    history
      .mockResolvedValueOnce({ items: [commit, commit] })
      .mockResolvedValueOnce({
        items: [{ ...commit, parentIds: ['0'.repeat(40)] }],
        hasMore: false
      })
      .mockResolvedValueOnce({ items: [commit], hasMore: true, limit: 50 })
      .mockResolvedValueOnce({ items: [commit] })
    await expect(readProjectGitEvents('a', a, cache)).rejects.toThrow()
    await expect(readProjectGitEvents('a', a, cache)).rejects.toThrow()
    await expect(readProjectGitEvents('a', a, cache)).rejects.toThrow()
    await expect(readProjectGitEvents('a', a, cache)).resolves.toHaveLength(1)
    expect(history).toHaveBeenCalledTimes(4)
  })
})
