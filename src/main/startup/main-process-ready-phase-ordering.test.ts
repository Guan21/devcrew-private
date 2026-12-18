import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { testApp, testProfile, startupState } = vi.hoisted(() => ({
  testApp: { isPackaged: true, once: vi.fn() },
  testProfile: vi.fn<() => 'default' | 'corporate'>(() => 'default'),
  startupState: { isServeMode: false, mainProcessI18nReady: Promise.resolve() }
}))
vi.mock('electron', () => ({ app: testApp }))
vi.mock('../../shared/corporate-build-profile', () => ({ getOrcaBuildProfile: testProfile }))
vi.mock('./main-process-state', () => ({ mainProcessState: startupState }))

const phaseEvents: string[] = []
let releaseI18n: (() => void) | null = null

vi.mock('./main-process-ready-foundation', () => ({
  initializeReadyFoundation: vi.fn(async () => {
    phaseEvents.push('foundation')
  })
}))
vi.mock('./main-process-ready-runtime', () => ({
  initializeReadyRuntimeServices: vi.fn(async () => {
    phaseEvents.push('runtime-services')
  })
}))
vi.mock('./main-process-i18n-menu', () => ({
  initializeMainProcessI18nAndMenu: vi.fn(
    () =>
      new Promise<void>((resolve) => {
        phaseEvents.push('i18n-start')
        releaseI18n = () => {
          phaseEvents.push('i18n-done')
          resolve()
        }
      })
  )
}))
vi.mock('./main-process-runtime-launch', () => ({
  initializeMainProcessRuntimeLaunch: vi.fn(async () => {
    phaseEvents.push('launch-start')
    await Promise.resolve()
    phaseEvents.push('window-created')
  })
}))

const { initializeMainProcessReady } = await import('./main-process-ready')

describe('ready-phase concurrency', () => {
  beforeEach(() => {
    phaseEvents.length = 0
    releaseI18n = null
  })

  it('creates the window without waiting for i18n and the native menu', async () => {
    const options = {
      openMainWindow: vi.fn(),
      handleMacAppActivation: vi.fn()
    } as unknown as Parameters<typeof initializeMainProcessReady>[0]

    const ready = initializeMainProcessReady(options)
    // Drain the launch phase's microtasks while i18n is still pending.
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve()
    }

    expect(phaseEvents).toEqual([
      'foundation',
      'runtime-services',
      'i18n-start',
      'launch-start',
      'window-created'
    ])

    releaseI18n?.()
    await ready
    expect(phaseEvents.at(-1)).toBe('i18n-done')
  })

  it('still resolves only once i18n and the menu have settled', async () => {
    const options = {
      openMainWindow: vi.fn(),
      handleMacAppActivation: vi.fn()
    } as unknown as Parameters<typeof initializeMainProcessReady>[0]

    const ready = initializeMainProcessReady(options)
    let settled = false
    void ready.then(() => {
      settled = true
    })
    for (let tick = 0; tick < 8; tick += 1) {
      await Promise.resolve()
    }

    expect(settled).toBe(false)
    releaseI18n?.()
    await ready
    expect(settled).toBe(true)
  })
})

describe('explicit offline Project Context startup', () => {
  const options = {
    openMainWindow: vi.fn(),
    handleMacAppActivation: vi.fn()
  } as unknown as Parameters<typeof initializeMainProcessReady>[0]
  const runWithReplay = async (
    check: (
      replay: {
        pin: { filePath: string; sha256: string }
        project: { projectId: string }
        signal: AbortSignal
      },
      lifetime: AbortController
    ) => Promise<void>
  ) => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-context-startup-'))
    const lifetime = new AbortController()
    const projectId = 'project-a'
    const bytes = JSON.stringify([
      {
        version: 1,
        eventId: 'task-start',
        eventType: 'task.started',
        occurredAt: '2026-11-20T08:00:00Z',
        projectId,
        taskId: 'task-a',
        actor: { type: 'human', id: 'owner-a' },
        source: 'approved-offline-test',
        payload: {}
      }
    ])
    const filePath = join(directory, 'replay.json')
    try {
      await writeFile(filePath, bytes)
      await check(
        {
          pin: { filePath, sha256: createHash('sha256').update(bytes).digest('hex') },
          project: { projectId },
          signal: lifetime.signal
        },
        lifetime
      )
    } finally {
      lifetime.abort()
      await rm(directory, { recursive: true, force: true })
    }
  }

  it('binds only an explicitly approved personal Team device and retires the map with its owner', async () => {
    const { initializeReadyFoundation } = await import('./main-process-ready-foundation')
    const { initializeMainProcessI18nAndMenu } = await import('./main-process-i18n-menu')
    const { openOfflineTeamProjectJournal } = await import('../offline-team-project-journal')
    const dir = await mkdtemp(join(tmpdir(), 'team-startup-'))
    const journal = openOfflineTeamProjectJournal(join(dir, 'data.db'))
    const principal = { actorId: 'actor', clientId: 'device' }
    const scope = { organizationId: 'org', teamId: 'team', projectId: 'a' }
    const key = generateKeyPairSync('ed25519')
    const owner = new AbortController()
    const signChallenge = vi.fn(async (message: Uint8Array) => sign(null, message, key.privateKey))
    const approvedTeam = {
      journal,
      principal,
      projectIds: ['a'],
      sign: signChallenge,
      signal: owner.signal
    }
    try {
      journal.setTeamMember(scope, principal, true)
      journal.setProjectRole(scope, principal, 'member')
      journal.registerDevice(principal, key.publicKey)
      testProfile.mockReturnValueOnce('corporate')
      vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
      await initializeMainProcessReady(options, undefined, { approvedTeam })
      expect(initializeReadyFoundation).toHaveBeenLastCalledWith(undefined, undefined)
      vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
      await initializeMainProcessReady(options, undefined, { approvedTeam })
      const approval = vi.mocked(initializeReadyFoundation).mock.lastCall?.[1]
      if (!approval?.watchTeamMap) {
        throw new Error('Expected a scoped Team subscription')
      }
      const signal = new AbortController().signal
      expect(approval.watchTeamMap('other', signal)).toBeNull()
      expect(signChallenge).not.toHaveBeenCalled()
      const stream = approval.watchTeamMap('a', signal)![Symbol.asyncIterator]()
      expect((await stream.next()).value).toMatchObject({
        type: 'map',
        snapshot: { projectId: 'a', tasks: [] }
      })
      expect(signChallenge).toHaveBeenCalledOnce()
      const pending = stream.next()
      owner.abort()
      expect((await pending).done).toBe(true)
      expect(approval.watchTeamMap('a', signal)).toBeNull()
    } finally {
      owner.abort()
      journal.close()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('passes the pinned file projection into the normal foundation and retires it on abort', async () => {
    const { initializeReadyFoundation } = await import('./main-process-ready-foundation')
    const { initializeMainProcessI18nAndMenu } = await import('./main-process-i18n-menu')
    vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
    await runWithReplay(async (approvedEventReplay, lifetime) => {
      await initializeMainProcessReady(options, undefined, { approvedEventReplay })
      const approval = vi.mocked(initializeReadyFoundation).mock.lastCall?.[1]
      expect(approval?.readMap?.()).toMatchObject({
        projectId: 'project-a',
        tasks: [{ taskId: 'task-a', lifecycle: 'started' }]
      })
      lifetime.abort()
      expect(approval?.readMap?.()).toBeNull()
    })
  })

  it('recovers from a bad digest and skips replay reads outside packaged personal desktop startup', async () => {
    const { initializeReadyFoundation } = await import('./main-process-ready-foundation')
    const { initializeMainProcessI18nAndMenu } = await import('./main-process-i18n-menu')
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await runWithReplay(async (approvedEventReplay) => {
        vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
        await initializeMainProcessReady(options, undefined, {
          approvedEventReplay: {
            ...approvedEventReplay,
            pin: { ...approvedEventReplay.pin, sha256: '0'.repeat(64) }
          }
        })
        expect(initializeReadyFoundation).toHaveBeenLastCalledWith(undefined, undefined)
        expect(warning).toHaveBeenCalledExactlyOnceWith(
          'Approved offline Project Context is unavailable'
        )
        warning.mockClear()
        testProfile.mockReturnValueOnce('corporate')
        vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
        await initializeMainProcessReady(options, undefined, { approvedEventReplay })
        expect(initializeReadyFoundation).toHaveBeenLastCalledWith(undefined, undefined)
        expect(warning).not.toHaveBeenCalled()

        testApp.isPackaged = false
        vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
        await initializeMainProcessReady(options, undefined, { approvedEventReplay })
        expect(initializeReadyFoundation).toHaveBeenLastCalledWith(undefined, undefined)

        testApp.isPackaged = true
        startupState.isServeMode = true
        vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
        await initializeMainProcessReady(options, undefined, { approvedEventReplay })
        expect(initializeReadyFoundation).toHaveBeenLastCalledWith(undefined, undefined)
      })
    } finally {
      testApp.isPackaged = true
      startupState.isServeMode = false
      warning.mockRestore()
    }
  })

  it('retires an approval already handed to foundation when window launch fails', async () => {
    const { initializeReadyFoundation } = await import('./main-process-ready-foundation')
    const { initializeMainProcessI18nAndMenu } = await import('./main-process-i18n-menu')
    const { initializeMainProcessRuntimeLaunch } = await import('./main-process-runtime-launch')
    vi.mocked(initializeMainProcessI18nAndMenu).mockResolvedValueOnce(undefined)
    vi.mocked(initializeMainProcessRuntimeLaunch).mockRejectedValueOnce(new Error('launch failed'))
    await runWithReplay(async (approvedEventReplay) => {
      await expect(
        initializeMainProcessReady(options, undefined, { approvedEventReplay })
      ).rejects.toThrow('launch failed')
      const approval = vi.mocked(initializeReadyFoundation).mock.lastCall?.[1]
      expect(approval?.readMap?.()).toBeNull()
    })
  })
})

describe('project source startup responders', () => {
  it('installs deny-if-unowned responders before profile-gated window ownership', () => {
    const foundation = readFileSync(
      join(process.cwd(), 'src/main/startup/main-process-ready-foundation.ts'),
      'utf8'
    )
    const responders = foundation.indexOf('ensureProjectSourceOperationResponders()')
    expect(responders).toBeGreaterThanOrEqual(0)
    expect(responders).toBeLessThan(foundation.indexOf('new MainProjectSourceBootstrap('))
  })
})

describe('initial proxy application ordering', () => {
  const readStartupSource = (file: string): string =>
    readFileSync(join(process.cwd(), 'src/main/startup', file), 'utf8')

  it('parks the default-session proxy apply instead of blocking window creation on it', () => {
    const foundation = readStartupSource('main-process-ready-foundation.ts')

    expect(foundation).toContain('state.initialProxyApplicationReady = applyElectronProxySettings(')
    // The request guard, not this phase, is what fences fetchers on the proxy; awaiting it here
    // only queued openMainWindow behind a ~24 ms setProxy round trip.
    expect(foundation).not.toMatch(/await\s+(?:state\.)?initialProxyApplication/)
  })

  it('awaits the proxy after the window opens and before the desktop relay starts', () => {
    const launch = readStartupSource('main-process-runtime-launch.ts')
    const desktopStart = launch.indexOf('async function launchDesktopMode(')
    const desktopEnd = launch.indexOf('\nexport async function initializeMainProcessRuntimeLaunch')
    expect(desktopStart).toBeGreaterThanOrEqual(0)
    expect(desktopEnd).toBeGreaterThan(desktopStart)
    const desktop = launch.slice(desktopStart, desktopEnd)

    const windowIndex = desktop.indexOf('openMainWindow()')
    const proxyIndex = desktop.indexOf('await state.initialProxyApplicationReady')
    const relayIndex = desktop.indexOf('new DesktopRelayService(')

    expect(windowIndex).toBeGreaterThanOrEqual(0)
    expect(proxyIndex).toBeGreaterThan(windowIndex)
    expect(relayIndex).toBeGreaterThan(proxyIndex)
  })

  it('waits for i18n before the only launch-phase dialog that reads a translated string', () => {
    const ready = readStartupSource('main-process-ready.ts')
    const launch = readStartupSource('main-process-runtime-launch.ts')

    // Published before the launch phase starts, or the barrier the dialog awaits is still the
    // default resolved promise.
    const publishIndex = ready.indexOf('state.mainProcessI18nReady = ')
    expect(publishIndex).toBeGreaterThanOrEqual(0)
    expect(ready.indexOf('initializeMainProcessRuntimeLaunch(options)')).toBeGreaterThan(
      publishIndex
    )
    expect(launch).toMatch(
      /state\.mainProcessI18nReady\.then\(\(\) =>\s*\n?\s*showRuntimeRpcStartupFailureDialog\(/
    )
  })

  it('keeps headless serve strictly ordered behind the proxy apply', () => {
    const launch = readStartupSource('main-process-runtime-launch.ts')
    const serveStart = launch.indexOf('async function launchServeMode(')
    const serveEnd = launch.indexOf('\nasync function launchDesktopMode(', serveStart)
    expect(serveStart).toBeGreaterThanOrEqual(0)
    expect(serveEnd).toBeGreaterThan(serveStart)
    const serve = launch.slice(serveStart, serveEnd)

    const proxyIndex = serve.indexOf('await state.initialProxyApplicationReady')
    const rpcIndex = serve.indexOf('runtimeRpc.start()')

    expect(proxyIndex).toBeGreaterThanOrEqual(0)
    expect(rpcIndex).toBeGreaterThan(proxyIndex)
  })
})
