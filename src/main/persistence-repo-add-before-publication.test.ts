import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createStore, makeRepo, testState } from './persistence-test-harness'
import { getLocalWorktreeScanGeneration } from './local-worktree-scan-generation'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(`encrypted:${value}`, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8').replace(/^encrypted:/, '')
  }
}))

describe('G2-C6 addRepo before-publication fence (feature-off)', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'devcrew-add-fence-'))
  })

  afterEach(() => {
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('notifies before new identity appears, then publishes inside the same mutation', async () => {
    const store = await createStore()
    const events: Array<{ stage: string; exists: boolean; mutating: boolean }> = []
    const before = store.subscribeBeforeMutations(() => {
      events.push({
        stage: 'before',
        exists: store.getRepo('new-source') !== undefined,
        mutating: store.isMutationInProgress()
      })
    })
    const after = store.subscribeMutations(() => {
      events.push({
        stage: 'after',
        exists: store.getRepo('new-source') !== undefined,
        mutating: store.isMutationInProgress()
      })
    })

    store.addRepo(makeRepo({ id: 'new-source', path: '/new-source' }))

    expect(events).toEqual([
      { stage: 'before', exists: false, mutating: true },
      { stage: 'after', exists: true, mutating: true }
    ])
    expect(store.getRepo('new-source')?.path).toBe('/new-source')
    expect(store.isMutationInProgress()).toBe(false)
    before()
    after()
  })

  it('fails closed on a rejecting before subscriber, without adding or bumping generation', async () => {
    const store = await createStore()
    const repoId = 'deny-add'
    const generation = getLocalWorktreeScanGeneration(repoId)
    const published = vi.fn()
    const after = store.subscribeMutations(published)
    const before = store.subscribeBeforeMutations(() => {
      expect(store.getRepo(repoId)).toBeUndefined()
      expect(store.isMutationInProgress()).toBe(true)
      throw new Error('RETIREMENT_FAILED')
    })

    expect(() => store.addRepo(makeRepo({ id: repoId }))).toThrow('RETIREMENT_FAILED')
    expect(store.getRepo(repoId)).toBeUndefined()
    expect(getLocalWorktreeScanGeneration(repoId)).toBe(generation)
    expect(store.isMutationInProgress()).toBe(false)
    expect(published).not.toHaveBeenCalled()

    before()
    store.addRepo(makeRepo({ id: repoId }))
    expect(store.getRepo(repoId)).toBeDefined()
    expect(published).toHaveBeenCalledOnce()
    after()
  })

  it('re-fences registration after removal of the same repository id', async () => {
    const store = await createStore()
    const repoId = 'rebind-same-id'
    store.addRepo(makeRepo({ id: repoId, path: '/old-source' }))
    store.removeProject(repoId)

    const observed: Array<{ stage: string; path: string | undefined }> = []
    const before = store.subscribeBeforeMutations(() => {
      observed.push({ stage: 'before', path: store.getRepo(repoId)?.path })
    })
    const after = store.subscribeMutations(() => {
      observed.push({ stage: 'after', path: store.getRepo(repoId)?.path })
    })

    store.addRepo(makeRepo({ id: repoId, path: '/replacement-source' }))
    expect(observed).toEqual([
      { stage: 'before', path: undefined },
      { stage: 'after', path: '/replacement-source' }
    ])
    expect(store.getRepo(repoId)?.path).toBe('/replacement-source')
    before()
    after()
  })
})
