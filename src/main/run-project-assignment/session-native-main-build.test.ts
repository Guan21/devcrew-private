import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => {
  const root = 'C:/dae9/profile'
  return {
    root,
    packaged: false,
    userData: root,
    environmentData: root,
    storeFile: `${root}/orca-data.json`,
    database: `${root}/orchestration.db`,
    config: { schemaVersion: 1, enabled: true } as Record<string, unknown>,
    serve: false,
    relay: 'offline',
    devices: [] as string[],
    addonAvailable: true,
    documentAccepted: true,
    source: vi.fn(),
    operation: vi.fn<(options: { allowSubmit: () => boolean }) => void>(),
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
vi.mock('node:fs', () => ({
  readFileSync: () => JSON.stringify(f.config),
  realpathSync: { native: (path: string) => path.replaceAll('\\', '/') }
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
    get isServeMode() {
      return f.serve
    },
    get desktopRelayStatus() {
      return f.relay
    },
    runtimeRpc: { getDeviceRegistry: () => ({ listDevices: () => f.devices }) },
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
      return {}
    }
    dispose() {}
  }
}))
vi.mock('./session-project-source', () => ({
  SessionProjectSource: class {
    constructor(options: unknown) {
      f.source(options)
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
vi.mock('./session-native-operation', () => ({
  attachSessionNativeOperation: (_runtime: unknown, options: { allowSubmit: () => boolean }) => {
    f.operation(options)
    return { subscribe: () => () => {}, dispose() {}, revoke() {} }
  }
}))
import { attachSessionNativeExecutionWindow } from './session-native-main'

const event = {} as never
function attach() {
  const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  attachSessionNativeExecutionWindow({ webContents: contents, isDestroyed: () => false } as never)
  return f.handlers.get('isolated-native:enabled')!(event)
}

describe.skipIf(process.platform !== 'win32')('actual isolated Main build composition', () => {
  beforeEach(() => {
    Object.assign(f, {
      packaged: false,
      userData: f.root,
      environmentData: f.root,
      storeFile: `${f.root}/orca-data.json`,
      database: `${f.root}/orchestration.db`,
      config: { schemaVersion: 1, enabled: true },
      serve: false,
      relay: 'offline',
      devices: [],
      addonAvailable: true,
      documentAccepted: true
    })
    f.source.mockClear()
    f.operation.mockClear()
    vi.stubGlobal('__ORCA_BUILD_PROFILE__', 'default')
    vi.stubGlobal('__ORCA_ISOLATED_NATIVE_BUILD__', 'windows-personal-offline-v1')
  })
  afterEach(() => vi.unstubAllGlobals())

  it('retains the approved development composition but never enables submit', () => {
    expect(attach()).toBe(true)
    expect(f.source).toHaveBeenCalledOnce()
    expect(f.operation.mock.calls[0]?.[0].allowSubmit()).toBe(false)
  })
  it.each([
    'E:/AgentData/Codex/task-work/phase2-item3-session-binding-20261129/profile',
    'C:/dae9/profile-other',
    'C:/other/profile'
  ])('rejects a coherent but unapproved profile at %s', (root) => {
    Object.assign(f, {
      userData: root,
      environmentData: root,
      storeFile: `${root}/orca-data.json`,
      database: `${root}/orchestration.db`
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
})
