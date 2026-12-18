import { describe, expect, it } from 'vitest'
import { SessionProjectSource } from './session-project-source'

function fixture() {
  let time = 1
  let session: object | null = {}
  let validRoot = true
  let closed = 0
  let mutation: (() => void) | undefined
  let confirm: (detail: string) => Promise<boolean> = async () => true
  const catalog = {
    projects: [{ id: 'p', displayName: 'P', sourceRepoIds: ['repo'] }],
    setups: [
      {
        id: 'setup',
        projectId: 'p',
        repoId: 'repo',
        hostId: 'local',
        path: 'E:/root',
        setupState: 'ready'
      }
    ],
    repos: [{ id: 'repo', path: 'E:/root' }]
  }
  let workspace = {
    id: 'w',
    path: 'E:/root',
    repoId: 'repo',
    instanceId: 'instance',
    hostId: 'local',
    projectId: 'p',
    setupId: 'setup'
  }
  const source = new SessionProjectSource({
    enabled: () => true,
    session: () => session,
    catalog: () => catalog,
    workspace: () => workspace,
    subscribe: (listener) => {
      mutation = listener
      return () => {
        mutation = undefined
      }
    },
    acquireRoot: () =>
      validRoot
        ? {
            identity: 'physical-root',
            canonicalPath: 'E:/root',
            current: () => validRoot,
            close: () => {
              closed++
            }
          }
        : null,
    confirm: (detail) => confirm(detail),
    now: () => time
  })
  return {
    source,
    catalog,
    setSession: () => {
      session = {}
    },
    loseSession: () => {
      session = null
    },
    invalidate: () => mutation?.(),
    rootLost: () => {
      validRoot = false
    },
    closed: () => closed,
    tick: () => {
      time += 60_001
    },
    setConfirm: (callback: typeof confirm) => {
      confirm = callback
    },
    changeWorkspace: () => {
      workspace = { ...workspace, instanceId: 'new' }
    }
  }
}

describe('session Project source', () => {
  it('issues only after independent physical custody and purpose-specific Main confirmation', async () => {
    const f = fixture()
    expect(f.source.current('w')).toBeNull()
    expect(await f.source.authorize('p', 'w')).toBe(true)
    expect(f.source.current('w')).toMatchObject({ projectId: 'p', workspaceId: 'w' })
    expect(f.source.current('another')).toBeNull()
    f.source.dispose()
    expect(f.closed()).toBe(1)
  })
  it('cannot issue from catalog or confirmation when physical evidence is absent', async () => {
    const f = fixture()
    f.rootLost()
    expect(await f.source.authorize('p', 'w')).toBe(false)
    expect(f.source.current('w')).toBeNull()
  })
  it.each(['session', 'catalog', 'root', 'workspace', 'expiry', 'revoke'])(
    'retires on %s without another grant',
    async (reason) => {
      const f = fixture()
      await f.source.authorize('p', 'w')
      let invalidated = 0
      f.source.subscribe(() => {
        invalidated++
      })
      if (reason === 'session') {
        f.setSession()
      }
      if (reason === 'catalog') {
        f.invalidate()
      }
      if (reason === 'root') {
        f.rootLost()
      }
      if (reason === 'workspace') {
        f.changeWorkspace()
      }
      if (reason === 'expiry') {
        f.tick()
      }
      if (reason === 'revoke') {
        f.source.revoke()
      }
      expect(f.source.current('w')).toBeNull()
      expect(invalidated).toBeGreaterThan(0)
      expect(f.closed()).toBe(1)
    }
  )
  it('rejects a late confirmation after session replacement and closes provisional custody', async () => {
    const f = fixture()
    f.setConfirm(async () => {
      f.setSession()
      return true
    })
    expect(await f.source.authorize('p', 'w')).toBe(false)
    expect(f.source.current('w')).toBeNull()
    expect(f.closed()).toBe(1)
  })
  it('rejects cross-Project metadata and ambiguous setup rather than trusting selectors', async () => {
    const f = fixture()
    expect(await f.source.authorize('q', 'w')).toBe(false)
    f.catalog.setups.push({ ...f.catalog.setups[0]!, id: 'ambiguous' })
    expect(await f.source.authorize('p', 'w')).toBe(false)
  })
  it('catalog A to B to A during confirmation never restores pending authority', async () => {
    const f = fixture()
    f.setConfirm(async () => {
      f.invalidate()
      f.invalidate()
      return true
    })
    expect(await f.source.authorize('p', 'w')).toBe(false)
    expect(f.source.current('w')).toBeNull()
  })
})
