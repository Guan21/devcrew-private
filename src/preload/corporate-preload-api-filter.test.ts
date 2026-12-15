import { describe, expect, it, vi } from 'vitest'
import { filterPreloadApiForBuildProfile } from './corporate-preload-api-filter'

it('omits local Harness control in corporate builds', () => {
  const harnessControl = { request: vi.fn() }
  expect(filterPreloadApiForBuildProfile({ harnessControl }, 'corporate')).not.toHaveProperty(
    'harnessControl'
  )
  expect(filterPreloadApiForBuildProfile({ harnessControl }, 'default').harnessControl).toBe(
    harnessControl
  )
})

it('blocks isolated session binding in Corporate even if an unguarded namespace is supplied', async () => {
  const remote = vi.fn()
  const filtered = filterPreloadApiForBuildProfile(
    {
      sessionNativeExecution: {
        enabled: remote,
        authorize: remote,
        read: remote,
        revoke: remote,
        onInvalidated: remote
      }
    },
    'corporate'
  )
  expect(await filtered.sessionNativeExecution.enabled()).toBe(false)
  expect(await filtered.sessionNativeExecution.authorize()).toEqual({ availability: 'NOT_PROVEN' })
  expect(await filtered.sessionNativeExecution.read()).toEqual({ availability: 'NOT_PROVEN' })
  await filtered.sessionNativeExecution.revoke()
  filtered.sessionNativeExecution.onInvalidated(() => {})()
  expect(remote).not.toHaveBeenCalled()
})

describe('corporate preload API filter', () => {
  it('exposes local inspection while preventing cloud and integration bridge calls', async () => {
    const remote = vi.fn()
    const api = {
      skills: {
        discover: async () => [],
        freshnessInventory: async () => ({}),
        deleteSupported: async () => true,
        listOwnedShares: remote,
        getPackage: remote,
        installShare: remote
      },
      linear: { connect: remote, status: remote },
      jira: { connect: remote, status: remote }
    }
    const filtered = filterPreloadApiForBuildProfile(api, 'corporate')
    await expect(filtered.skills.freshnessInventory()).resolves.toEqual({})
    await expect(filtered.skills.deleteSupported()).resolves.toBe(true)
    for (const action of [
      filtered.skills.listOwnedShares,
      filtered.skills.getPackage,
      filtered.skills.installShare,
      filtered.linear.connect,
      filtered.jira.status
    ]) {
      await expect(action()).rejects.toThrow('Capability disabled in corporate build')
    }
    expect(remote).not.toHaveBeenCalled()
  })

  it('exposes declared local history methods while refusing undeclared remote methods', async () => {
    const listSessions = vi.fn().mockResolvedValue({ sessions: [], issues: [] })
    const syncToCloud = vi.fn()
    const api = {
      aiVault: { listSessions, onWindowFocused: () => () => undefined, syncToCloud }
    }
    const filtered = filterPreloadApiForBuildProfile(api, 'corporate')

    await expect(filtered.aiVault.listSessions()).resolves.toEqual({ sessions: [], issues: [] })
    expect(listSessions).toHaveBeenCalledOnce()
    expect(filtered.aiVault.onWindowFocused()).toBeTypeOf('function')
    await expect(filtered.aiVault.syncToCloud()).rejects.toThrow(
      'Capability disabled in corporate build: ai-vault'
    )
    expect(syncToCloud).not.toHaveBeenCalled()
  })

  it('keeps the default preload API unchanged', () => {
    const api = {
      app: { getVersion: () => Promise.resolve('1.0.0') },
      skills: { discover: () => Promise.resolve([]) }
    }

    expect(filterPreloadApiForBuildProfile(api, 'default')).toEqual(api)
  })

  it('replaces disabled corporate namespaces with fail-closed bridges', async () => {
    const api = {
      app: { getVersion: () => Promise.resolve('1.0.0') },
      skills: { discover: () => Promise.resolve([]), getUpdateRun: () => Promise.resolve(null) },
      mobile: { onRelayStatusChanged: () => () => undefined },
      telemetryTrack: () => Promise.resolve()
    }

    const filtered = filterPreloadApiForBuildProfile(api, 'corporate')

    expect(filtered.app).toBe(api.app)
    await expect(filtered.skills.discover()).resolves.toEqual([])
    await expect(filtered.skills.getUpdateRun()).rejects.toThrow(
      'Capability disabled in corporate build: skills'
    )
    expect(filtered.mobile.onRelayStatusChanged()).toBeTypeOf('function')
    await expect(filtered.telemetryTrack()).rejects.toThrow(
      'Capability disabled in corporate build: telemetry'
    )
  })

  it('preserves disabled namespace bridge shape as plain own properties', async () => {
    const api = {
      app: { getVersion: () => Promise.resolve('1.0.0') },
      crashReports: { readAll: () => Promise.resolve([]) },
      remoteWorkspace: { consumeStartupIntent: () => Promise.resolve(null) },
      ui: { isMaximized: () => Promise.resolve(false) },
      skills: {
        discover: () => Promise.resolve([]),
        onChanged: () => () => undefined,
        packages: {
          install: () => Promise.resolve()
        }
      }
    }

    const filtered = filterPreloadApiForBuildProfile(api, 'corporate')

    expect(Object.keys(filtered.skills)).toEqual(['discover', 'onChanged', 'packages'])
    expect(Object.keys(filtered.skills.packages)).toEqual(['install'])
    expect(filtered.ui).toBe(api.ui)
    expect(filtered.remoteWorkspace).toBe(api.remoteWorkspace)
    expect(filtered.crashReports).toBe(api.crashReports)
    await expect(filtered.skills.discover()).resolves.toEqual([])
    expect(filtered.skills.onChanged()).toBeTypeOf('function')
    await expect(filtered.skills.packages.install()).rejects.toThrow(
      'Capability disabled in corporate build: skills'
    )
  })
})

it('blocks Run assignment in Corporate builds before reaching Main', async () => {
  const call = vi.fn().mockResolvedValue({})
  const subscribe = vi.fn<(_listener: () => void) => () => void>(() => () => {})
  const filtered = filterPreloadApiForBuildProfile(
    {
      runProjectAssignment: {
        options: call,
        select: call,
        mutate: call,
        records: call,
        onRecordsInvalidated: subscribe
      }
    },
    'corporate'
  )
  await expect(filtered.runProjectAssignment.options()).rejects.toThrow('disabled in corporate')
  await expect(filtered.runProjectAssignment.records()).rejects.toThrow('disabled in corporate')
  filtered.runProjectAssignment.onRecordsInvalidated(() => {})()
  await expect(filtered.runProjectAssignment.select()).rejects.toThrow('disabled in corporate')
  await expect(filtered.runProjectAssignment.mutate()).rejects.toThrow('disabled in corporate')
  expect(call).not.toHaveBeenCalled()
  expect(subscribe).not.toHaveBeenCalled()
})
