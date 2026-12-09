import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => {
  const root = 'E:\\AgentData\\Codex\\task-work\\devcrew-item3-20261126\\userData'
  return {
    root,
    packaged: false,
    registryReady: true,
    storeListeners: new Set<() => void>(),
    catalogListeners: new Set<() => void>(),
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    install: vi.fn<() => void>(() => {
      throw new Error('private schema failure')
    })
  }
})
vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return f.packaged
    },
    getPath: () => f.root
  },
  dialog: {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => f.handlers.set(name, fn),
    removeHandler: (name: string) => f.handlers.delete(name)
  }
}))
vi.mock('./personal-execution-main-profile', () => ({
  afterPersonalExecutionProfilePersistence: () => () => {},
  readPersonalExecutionProfile: () =>
    f.packaged && f.registryReady ? { root: f.root, database: `${f.root}\\orchestration.db` } : null
}))
vi.mock('node:fs', () => ({
  readFileSync: () => '{"enabled":true,"schemaVersion":1}',
  realpathSync: { native: (path: string) => path.replaceAll('/', '\\') }
}))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => f.root })
}))
vi.mock('../persistence', () => ({ getCanonicalUserDataPath: () => f.root }))
vi.mock('../startup/main-process-state', () => ({
  mainProcessState: {
    isServeMode: false,
    desktopRelayStatus: 'offline',
    store: {
      runtime: { dataFile: `${f.root}\\orca-data.json` },
      getProjects: () => [],
      subscribeMutations: (listener: () => void) => {
        f.storeListeners.add(listener)
        return () => f.storeListeners.delete(listener)
      }
    },
    runtimeRpc: { getDeviceRegistry: () => (f.registryReady ? { listDevices: () => [] } : null) },
    runtime: {
      getOrchestrationDb: () => ({
        db: {
          prepare: () => ({ all: () => [{ name: 'main', file: `${f.root}\\orchestration.db` }] })
        }
      })
    },
    projectSourceCatalog: {
      readCatalog: () => ({ projects: [] }),
      subscribe: (listener: () => void) => {
        f.catalogListeners.add(listener)
        return () => f.catalogListeners.delete(listener)
      }
    }
  }
}))
vi.mock('../runtime/orchestration/db/run-project-assignment-schema', () => ({
  installRunProjectAssignmentSchema: f.install
}))
vi.mock('../runtime/orchestration/db/run-project-assignment-ledger', () => ({
  RunProjectAssignmentLedger: class {
    maintenance() {}
  }
}))

import { attachRunProjectAssignment, completeRunProjectAssignmentStartup } from './bootstrap'
import { mainProcessState as state } from '../startup/main-process-state'
import { RunAssignmentController } from './controller'
import * as admissions from './native-run-admission'

describe.skipIf(process.platform !== 'win32')('optional assignment startup failure', () => {
  beforeEach(() => {
    f.install.mockClear()
  })
  const previous = (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__
  afterEach(() => {
    f.packaged = false
    f.registryReady = true
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = previous
  })
  it('installs Personal assignment once after RPC readiness without re-registering channels', () => {
    f.packaged = true
    f.registryReady = false
    f.install.mockImplementationOnce(() => {})
    const contents = Object.assign(new EventEmitter(), {
      session: {},
      isDestroyed: () => false,
      send: vi.fn()
    })
    const window = { webContents: contents, isDestroyed: () => false } as never
    const before = f.install.mock.calls.length
    attachRunProjectAssignment(window)
    const channels = [...f.handlers.keys()]
    expect(f.install.mock.calls.length).toBe(before)
    f.registryReady = true
    completeRunProjectAssignmentStartup(window, false)
    expect(f.install.mock.calls.length).toBe(before)
    completeRunProjectAssignmentStartup(window, true)
    completeRunProjectAssignmentStartup(window, true)
    expect(f.install.mock.calls.length).toBe(before + 1)
    expect([...f.handlers.keys()]).toEqual(channels)
    contents.emit('destroyed')
  })
  it.each(['store', 'runtime', 'runtimeRpc', 'activeOrcaProfile'] as const)(
    'refuses deferred assignment after %s identity replacement',
    (key) => {
      f.packaged = true
      f.registryReady = false
      const contents = Object.assign(new EventEmitter(), { session: {}, isDestroyed: () => false })
      const window = { webContents: contents, isDestroyed: () => false } as never
      const original = state[key]
      const before = f.install.mock.calls.length
      attachRunProjectAssignment(window)
      try {
        Object.assign(state, { [key]: {} })
        f.registryReady = true
        completeRunProjectAssignmentStartup(window, true)
        expect(f.install.mock.calls.length).toBe(before)
      } finally {
        Object.assign(state, { [key]: original })
        contents.emit('destroyed')
      }
    }
  )
  it('ignores readiness for replaced and destroyed assignment windows', () => {
    f.packaged = true
    f.registryReady = false
    const first = Object.assign(new EventEmitter(), { session: {}, isDestroyed: () => false })
    const second = Object.assign(new EventEmitter(), { session: {}, isDestroyed: () => false })
    const oldWindow = { webContents: first, isDestroyed: () => false } as never
    const window = { webContents: second, isDestroyed: () => false } as never
    const before = f.install.mock.calls.length
    attachRunProjectAssignment(oldWindow)
    attachRunProjectAssignment(window)
    f.registryReady = true
    completeRunProjectAssignmentStartup(oldWindow, true)
    second.emit('destroyed')
    completeRunProjectAssignmentStartup(window, true)
    expect(f.install.mock.calls.length).toBe(before)
  })
  it('keeps normal window startup usable when optional schema installation fails', () => {
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = 'default'
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false })
    expect(() =>
      attachRunProjectAssignment({ webContents: contents, isDestroyed: () => false } as never)
    ).not.toThrow()
    expect(f.install).toHaveBeenCalledOnce()
    expect(f.handlers.get('run-assignment:options')?.({})).toMatchObject({
      enabled: false,
      runs: [],
      projects: []
    })
    contents.emit('destroyed')
    expect(f.handlers.size).toBe(0)
  })

  it('disposes the previous Main authority when attaching a replacement window', () => {
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = 'default'
    f.install.mockImplementationOnce(() => {}).mockImplementationOnce(() => {})
    const dispose = vi.spyOn(RunAssignmentController.prototype, 'dispose')
    const first = Object.assign(new EventEmitter(), {
      session: {},
      isDestroyed: () => false,
      send: vi.fn()
    })
    const second = Object.assign(new EventEmitter(), {
      session: {},
      isDestroyed: () => false,
      send: vi.fn()
    })
    attachRunProjectAssignment({ webContents: first, isDestroyed: () => false } as never)
    attachRunProjectAssignment({ webContents: second, isDestroyed: () => false } as never)
    expect(dispose).toHaveBeenCalledOnce()
    first.emit('destroyed')
    expect([...f.handlers.keys()].sort()).toEqual([
      'isolated-native:authorize',
      'isolated-native:enabled',
      'isolated-native:list-attempts',
      'isolated-native:prepare',
      'isolated-native:read',
      'isolated-native:read-attempt',
      'isolated-native:revoke',
      'isolated-native:submit',
      'isolated-native:workspaces',
      'run-assignment:mutate',
      'run-assignment:options',
      'run-assignment:records',
      'run-assignment:select'
    ])
    second.emit('destroyed')
    expect(f.handlers.size).toBe(0)
    dispose.mockRestore()
  })

  it('retires observations on every store/catalog change and unsubscribes on disposal', () => {
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = 'default'
    f.install.mockImplementationOnce(() => {})
    const invalidate = vi.spyOn(admissions, 'invalidateNativeRunAdmissions')
    const contents = Object.assign(new EventEmitter(), {
      session: {},
      isDestroyed: () => false,
      send: vi.fn()
    })
    attachRunProjectAssignment({ webContents: contents, isDestroyed: () => false } as never)
    for (const notify of f.storeListeners) {
      notify()
    }
    for (const notify of f.catalogListeners) {
      notify()
    }
    expect(invalidate).toHaveBeenCalledTimes(2)
    contents.emit('destroyed')
    expect(f.storeListeners.size).toBe(0)
    expect(f.catalogListeners.size).toBe(0)
    invalidate.mockRestore()
  })
})
