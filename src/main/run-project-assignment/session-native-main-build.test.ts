import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => {
  const root = 'C:/dae9/profile'
  return {
    root,
    packaged: false,
    installedProfile: null as { root: string; database: string } | null,
    userData: root,
    environmentData: root,
    storeFile: `${root}/profiles/local-default/orca-data.json`,
    activeProfile: {} as Record<string, unknown> | null,
    links: new Set<string>(),
    realpaths: new Map<string, string>(),
    pathError: '',
    realpathError: '',
    database: `${root}/orchestration.db`,
    config: { schemaVersion: 1, enabled: true } as Record<string, unknown>,
    serve: false,
    relay: 'offline',
    devices: [] as string[],
    registryReady: true,
    persistenceReady: new Set<() => void>(),
    readOperation: vi.fn(() => ({ state: 'IDLE' })),
    addonAvailable: true,
    documentAccepted: true,
    source: vi.fn(),
    resultRead: vi.fn(() => ({ availability: 'NOT_PROVEN', reason: 'stored' })),
    activeGrant: true,
    authorize: vi.fn(async () => undefined),
    documentEpoch: {},
    operation: vi.fn<(options: { readLaunch(cwd: string): unknown }) => void>(),
    prepareAccount: vi.fn(() => false),
    personalLaunch: vi.fn(() => null),
    handlers: new Map<string, (...args: never[]) => unknown>()
  }
})
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return f.packaged
    },
    getPath: () => f.userData
  },
  dialog: { showMessageBox: vi.fn() },
  ipcMain: {
    handle: (name: string, fn: (...args: never[]) => unknown) => f.handlers.set(name, fn),
    removeHandler: (name: string) => f.handlers.delete(name)
  }
}))
vi.mock('./personal-execution-main-profile', () => ({
  readPersonalExecutionProfile: () => f.installedProfile,
  afterPersonalExecutionProfilePersistence: (current: () => boolean, ready: () => void) => {
    const callback = () => {
      if (current()) {
        ready()
      }
    }
    f.persistenceReady.add(callback)
    return () => f.persistenceReady.delete(callback)
  }
}))
vi.mock('./personal-execution-account', () => ({
  readPersonalExecutionAccount: () => null,
  preparePersonalExecutionAccount: () => f.prepareAccount(),
  confirmPersonalExecutionTask: vi.fn(async () => false)
}))
vi.mock('./session-native-personal-launch', () => ({
  readSessionNativePersonalLaunch: () => f.personalLaunch()
}))
vi.mock('../startup/login-shell-environment', () => ({
  resolveLoginShellEnvironment: async () => ({})
}))
vi.mock('node:fs', () => ({
  readFileSync: () => JSON.stringify(f.config),
  lstatSync: (path: string) => {
    const key = path.replaceAll('\\', '/')
    if (key === f.pathError) {
      throw new Error('lstat denied')
    }
    return { isSymbolicLink: () => f.links.has(key) }
  },
  realpathSync: {
    native: (path: string) => {
      const key = path.replaceAll('\\', '/')
      if (key === f.realpathError) {
        throw new Error('realpath denied')
      }
      return f.realpaths.get(key) ?? key
    }
  }
}))
vi.mock('node:module', () => ({
  createRequire: () => () => {
    if (!f.addonAvailable) {
      throw new Error('missing native producer')
    }
    return {}
  }
}))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => f.environmentData })
}))
vi.mock('../startup/main-process-state', () => ({
  mainProcessState: {
    get activeOrcaProfile() {
      return f.activeProfile
    },
    get isServeMode() {
      return f.serve
    },
    get desktopRelayStatus() {
      return f.relay
    },
    runtimeRpc: {
      getDeviceRegistry: () => (f.registryReady ? { listDevices: () => f.devices } : null)
    },
    store: {
      runtime: {
        get dataFile() {
          return f.storeFile
        }
      },
      getProjects: () => [],
      getProjectHostSetups: () => [],
      getRepos: () => []
    },
    runtime: {
      getOrchestrationDb: () => ({
        db: { prepare: () => ({ all: () => [{ name: 'main', file: f.database }] }) }
      })
    }
  }
}))
vi.mock('./session-native-document', () => ({
  SessionNativeDocument: class {
    accepts() {
      return f.documentAccepted
    }
    current() {
      return f.documentEpoch
    }
    dispose() {}
  }
}))
vi.mock('./session-native-attempt-results', () => ({
  SessionNativeAttemptResults: class {
    read = f.resultRead
  }
}))
vi.mock('./session-project-source', () => ({
  SessionProjectSource: class {
    constructor(options: unknown) {
      f.source(options)
    }
    authorize = f.authorize
    current(workspaceId: string) {
      return f.activeGrant && workspaceId === 'workspace' ? { projectId: 'project' } : null
    }
    subscribe() {
      return () => {}
    }
    revoke() {}
    dispose() {}
  }
}))
vi.mock('./session-native-execution', () => ({
  attachSessionNativeExecution: () => ({ subscribe: () => () => {}, dispose() {} })
}))
vi.mock('./session-native-offline-launch', () => ({ readSessionNativeOfflineLaunch: () => null }))
vi.mock('./session-native-structured-operation', () => ({
  createSessionNativeStructuredOperation: (options: { readLaunch(cwd: string): unknown }) => {
    f.operation(options)
    return {
      subscribe: () => () => {},
      dispose() {},
      revoke() {},
      read: f.readOperation,
      canAuthorize: () => true
    }
  }
}))
import {
  attachSessionNativeExecutionWindow,
  completeSessionNativeExecutionStartup
} from './session-native-main'
import { mainProcessState as state } from '../startup/main-process-state'

const event = {} as never
function attachWindow() {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  const window = { webContents: contents, isDestroyed: () => false } as never
  attachSessionNativeExecutionWindow(window)
  return window
}
function attach() {
  attachWindow()
  return f.handlers.get('isolated-native:enabled')!(event)
}

describe.skipIf(process.platform !== 'win32')('actual isolated Main build composition', () => {
  beforeEach(() => {
    Object.assign(f, {
      packaged: false,
      installedProfile: null,
      activeGrant: true,
      userData: f.root,
      environmentData: f.root,
      storeFile: `${f.root}/profiles/local-default/orca-data.json`,
      activeProfile: {
        index: { activeProfileId: 'local-default' },
        profile: { id: 'local-default', kind: 'local' },
        profileDirectory: `${f.root}/profiles/local-default`,
        dataFile: `${f.root}/profiles/local-default/orca-data.json`
      },
      pathError: '',
      realpathError: '',
      database: `${f.root}/orchestration.db`,
      config: { schemaVersion: 1, enabled: true },
      serve: false,
      relay: 'offline',
      devices: [],
      registryReady: true,
      addonAvailable: true,
      documentAccepted: true
    })
    f.authorize.mockClear()
    f.readOperation.mockClear()
    f.source.mockClear()
    f.operation.mockClear()
    f.prepareAccount.mockReset().mockReturnValue(false)
    f.personalLaunch.mockReset().mockReturnValue(null)
    f.links.clear()
    f.realpaths.clear()
    f.persistenceReady.clear()
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
    vi.stubGlobal('__ORCA_ISOLATED_NATIVE_BUILD__', 'windows-personal-offline-v1')
  })
  it('installs the Personal composition from its Main-owned normal profile', () => {
    vi.stubGlobal(
      'process',
      Object.assign(Object.create(process), { resourcesPath: 'C:/DevCrew/resources' })
    )
    f.packaged = true
    f.installedProfile = { root: f.root, database: `${f.root}/orchestration.db` }
    expect(attach()).toBe(true)
    expect(f.operation).toHaveBeenCalledWith(
      expect.objectContaining({ personal: true, confirmPrompt: expect.any(Function) })
    )
    const readLaunch = f.operation.mock.calls[0]![0].readLaunch
    expect(readLaunch('E:/actual-project')).toBeNull()
    expect(f.personalLaunch).not.toHaveBeenCalled()
    f.prepareAccount.mockImplementationOnce(() => {
      expect(f.personalLaunch).not.toHaveBeenCalled()
      return true
    })
    readLaunch('E:/actual-project')
    expect(f.prepareAccount).toHaveBeenCalledTimes(2)
    expect(f.personalLaunch).toHaveBeenCalledOnce()
    f.installedProfile = null
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
  })
  it('resolves the installed profile after delayed RPC registry readiness', () => {
    vi.stubGlobal(
      'process',
      Object.assign(Object.create(process), { resourcesPath: 'C:/DevCrew/resources' })
    )
    f.packaged = true
    f.installedProfile = null
    const window = attachWindow()
    expect(f.source).not.toHaveBeenCalled()
    const channels = [...f.handlers.keys()]
    f.installedProfile = { root: f.root, database: `${f.root}/orchestration.db` }
    completeSessionNativeExecutionStartup(window, false)
    expect(f.source).not.toHaveBeenCalled()
    completeSessionNativeExecutionStartup(window, true)
    completeSessionNativeExecutionStartup(window, true)
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(true)
    expect([...f.handlers.keys()]).toEqual(channels)
  })
  it('installs once when persistence becomes ready after both initial startup attempts', () => {
    vi.stubGlobal(
      'process',
      Object.assign(Object.create(process), { resourcesPath: 'C:/DevCrew/resources' })
    )
    f.packaged = true
    f.installedProfile = null
    const window = attachWindow()
    completeSessionNativeExecutionStartup(window, true)
    expect(f.source).not.toHaveBeenCalled()
    f.installedProfile = { root: f.root, database: `${f.root}/orchestration.db` }
    for (const callback of f.persistenceReady) {
      callback()
    }
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(true)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('installs the QA structured composition and refuses absent offline launch proof', () => {
    expect(attach()).toBe(true)
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.operation.mock.calls[0]?.[0].readLaunch('E:/qa')).toBeNull()
  })
  it('reads historical results only under current Project/workspace authorization and the exact document', () => {
    expect(attach()).toBe(true)
    const read = f.handlers.get('isolated-native:read-attempt')!
    expect(
      read(event, { projectId: 'project', workspaceId: 'workspace', attemptId: 'old' } as never)
    ).toEqual({ availability: 'NOT_PROVEN', reason: 'stored' })
    const calls = f.resultRead.mock.calls.length
    read(event, { projectId: 'foreign', workspaceId: 'workspace', attemptId: 'old' } as never)
    f.activeGrant = false
    read(event, { projectId: 'project', workspaceId: 'workspace', attemptId: 'old' } as never)
    f.documentAccepted = false
    read(event, { projectId: 'project', workspaceId: 'workspace', attemptId: 'old' } as never)
    expect(f.resultRead.mock.calls.length).toBe(calls)
  })
  it.each([
    'E:/AgentData/Codex/task-work/phase2-item3-session-binding-20261129/profile',
    'C:/dae9/profile-other',
    'C:/other/profile'
  ])('rejects a coherent but unapproved profile at %s', (root) => {
    Object.assign(f, {
      userData: root,
      environmentData: root,
      storeFile: `${root}/profiles/local-default/orca-data.json`,
      database: `${root}/orchestration.db`,
      activeProfile: {
        ...f.activeProfile,
        profileDirectory: `${root}/profiles/local-default`,
        dataFile: `${root}/profiles/local-default/orca-data.json`
      }
    })
    expect(attach()).toBe(false)
    expect(f.source).not.toHaveBeenCalled()
  })
  it.each([undefined, null, true, 'wrong', 'personal'])('rejects marker %s', (marker) => {
    vi.stubGlobal('__ORCA_ISOLATED_NATIVE_BUILD__', marker)
    expect(attach()).toBe(false)
    expect(f.source).not.toHaveBeenCalled()
  })
  it.each(['corporate', 'personal', undefined])('rejects product profile %s', (profile) => {
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', profile)
    expect(attach()).toBe(false)
  })
  it.each([
    'packaged',
    'serve',
    'paired',
    'relay',
    'config',
    'userData',
    'environmentData',
    'storeFile',
    'database',
    'addon'
  ])('preserves %s refusal', (reason) => {
    if (reason === 'packaged') {
      f.packaged = true
    }
    if (reason === 'serve') {
      f.serve = true
    }
    if (reason === 'paired') {
      f.devices = ['remote']
    }
    if (reason === 'relay') {
      f.relay = 'online'
    }
    if (reason === 'config') {
      f.config = { schemaVersion: 1, enabled: true, extra: true }
    }
    if (reason === 'userData') {
      f.userData = `${f.root}-other`
    }
    if (reason === 'environmentData') {
      f.environmentData = `${f.root}-other`
    }
    if (reason === 'storeFile') {
      f.storeFile = `${f.root}-other/orca-data.json`
    }
    if (reason === 'database') {
      f.database = `${f.root}-other/orchestration.db`
    }
    if (reason === 'addon') {
      f.addonAvailable = false
    }
    expect(attach()).toBe(false)
  })
  it('keeps document acceptance live after composition', () => {
    expect(attach()).toBe(true)
    f.documentAccepted = false
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
  })
  it.each([
    null,
    { index: undefined },
    { profile: undefined },
    { index: { activeProfileId: 'other' } },
    { profile: { id: 'other', kind: 'local' } },
    { profile: { id: 'local-default', kind: 'cloud-linked' } },
    { profileDirectory: `${f.root}/profiles/other` },
    { dataFile: `${f.root}/orca-data.json` }
  ])('rejects missing or inconsistent active profile %j', (override) => {
    f.activeProfile = override === null ? null : { ...f.activeProfile, ...override }
    expect(attach()).toBe(false)
    expect(f.source).not.toHaveBeenCalled()
  })
  it.each([
    `${f.root}/orca-data.json`,
    `${f.root}/profiles/other/orca-data.json`,
    `${f.root}/profiles/local-default-other/orca-data.json`,
    `${f.root}/profiles/other/../local-default/orca-data.json`,
    'C:/alias/orca-data.json'
  ])('rejects unapproved Store spelling %s even if it resolves to the fixed file', (file) => {
    f.storeFile = file
    f.realpaths.set(file, `${f.root}/profiles/local-default/orca-data.json`)
    expect(attach()).toBe(false)
  })
  it.each([
    f.root,
    `${f.root}/profiles`,
    `${f.root}/profiles/local-default`,
    `${f.root}/profiles/local-default/orca-data.json`
  ])('rejects observable links, canonical relocation and path errors at %s', (path) => {
    f.links.add(path)
    expect(attach()).toBe(false)
    f.links.clear()
    f.realpaths.set(path, path.replace('C:/dae9', 'C:/elsewhere'))
    expect(attach()).toBe(false)
    f.realpaths.clear()
    f.pathError = path
    expect(attach()).toBe(false)
    f.pathError = ''
    f.realpathError = path
    expect(attach()).toBe(false)
  })
  it.each(['profile', 'Store'])('rechecks %s changes after composition', (change) => {
    expect(attach()).toBe(true)
    if (change === 'profile') {
      f.activeProfile = null
    } else {
      f.storeFile = `${f.root}/orca-data.json`
    }
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
    const options = f.source.mock.calls[0]?.[0] as { enabled: () => boolean }
    expect(options.enabled()).toBe(false)
  })
  it('keeps early handlers unavailable until real registry readiness and installs once', async () => {
    f.registryReady = false
    const window = attachWindow()
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
    expect(f.source).not.toHaveBeenCalled()
    completeSessionNativeExecutionStartup(window, true)
    expect(f.source).not.toHaveBeenCalled()
    f.registryReady = true
    completeSessionNativeExecutionStartup(window, false)
    expect(f.source).not.toHaveBeenCalled()
    completeSessionNativeExecutionStartup(window, true)
    completeSessionNativeExecutionStartup(window, true)
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.operation).toHaveBeenCalledOnce()
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(true)
    expect(
      f.handlers.get('isolated-native:read')!(event, { projectId: 'project' } as never)
    ).toEqual({ state: 'IDLE' })
    expect(f.readOperation).toHaveBeenCalledWith('project')
    await f.handlers.get('isolated-native:authorize')!(event, {
      projectId: 'project',
      workspaceId: 'workspace'
    } as never)
    expect(f.authorize).toHaveBeenCalledWith('project', 'workspace')
  })
  it.each(['paired', 'serve', 'profile', 'store', 'runtime', 'rpc'])(
    'rechecks %s before deferred installation',
    (change) => {
      f.registryReady = false
      const window = attachWindow()
      f.registryReady = true
      const original = { store: state.store, runtime: state.runtime, runtimeRpc: state.runtimeRpc }
      try {
        if (change === 'paired') {
          f.devices = ['remote']
        }
        if (change === 'serve') {
          f.serve = true
        }
        if (change === 'profile') {
          f.activeProfile = null
        }
        if (change === 'store') {
          state.store = { ...state.store } as typeof state.store
        }
        if (change === 'runtime') {
          state.runtime = { ...state.runtime } as typeof state.runtime
        }
        if (change === 'rpc') {
          state.runtimeRpc = { ...state.runtimeRpc } as typeof state.runtimeRpc
        }
        completeSessionNativeExecutionStartup(window, true)
        expect(f.source).not.toHaveBeenCalled()
      } finally {
        Object.assign(state, original)
      }
    }
  )
  it('ignores readiness for replaced and destroyed window incarnations', () => {
    f.registryReady = false
    const old = attachWindow()
    const current = attachWindow()
    f.registryReady = true
    completeSessionNativeExecutionStartup(old, true)
    expect(f.source).not.toHaveBeenCalled()
    ;(current as unknown as { webContents: EventEmitter }).webContents.emit('destroyed')
    completeSessionNativeExecutionStartup(current, true)
    expect(f.source).not.toHaveBeenCalled()
  })
  it('does not replay a partially failed construction', () => {
    f.registryReady = false
    const window = attachWindow()
    f.registryReady = true
    f.operation.mockImplementationOnce(() => {
      throw new Error('operation construction failed')
    })
    completeSessionNativeExecutionStartup(window, true)
    completeSessionNativeExecutionStartup(window, true)
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.operation).toHaveBeenCalledOnce()
    expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
  })

  it.each(['store', 'runtime', 'rpc'])(
    'retires installed handlers after %s identity replacement',
    (change) => {
      expect(attach()).toBe(true)
      const original = { store: state.store, runtime: state.runtime, runtimeRpc: state.runtimeRpc }
      try {
        if (change === 'store') {
          state.store = { ...state.store } as typeof state.store
        }
        if (change === 'runtime') {
          state.runtime = { ...state.runtime } as typeof state.runtime
        }
        if (change === 'rpc') {
          state.runtimeRpc = { ...state.runtimeRpc } as typeof state.runtimeRpc
        }
        expect(f.handlers.get('isolated-native:enabled')!(event)).toBe(false)
        const options = f.source.mock.calls[0]?.[0] as { enabled: () => boolean }
        expect(options.enabled()).toBe(false)
      } finally {
        Object.assign(state, original)
      }
    }
  )
})
