import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const f = vi.hoisted(() => {
  const root = 'E:\\AgentData\\Codex\\task-work\\devcrew-item3-20261126\\userData'
  return {
    root,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    install: vi.fn<() => void>(() => {
      throw new Error('private schema failure')
    })
  }
})
vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => f.root },
  dialog: {},
  ipcMain: {
    handle: (name: string, fn: (...args: unknown[]) => unknown) => f.handlers.set(name, fn),
    removeHandler: (name: string) => f.handlers.delete(name)
  }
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
      subscribeMutations: () => () => {}
    },
    runtimeRpc: { getDeviceRegistry: () => ({ listDevices: () => [] }) },
    runtime: {
      getOrchestrationDb: () => ({
        db: {
          prepare: () => ({ all: () => [{ name: 'main', file: `${f.root}\\orchestration.db` }] })
        }
      })
    },
    projectSourceCatalog: { readCatalog: () => ({ projects: [] }), subscribe: () => () => {} }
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

import { attachRunProjectAssignment } from './bootstrap'
import { RunAssignmentController } from './controller'

describe.skipIf(process.platform !== 'win32')('optional assignment startup failure', () => {
  const previous = (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__
  afterEach(() => {
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = previous
  })
  it('keeps normal window startup usable when optional schema installation fails', () => {
    ;(globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__ = 'default'
    const contents = new EventEmitter()
    expect(() => attachRunProjectAssignment({ webContents: contents } as never)).not.toThrow()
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
    const first = Object.assign(new EventEmitter(), { session: {} })
    const second = Object.assign(new EventEmitter(), { session: {} })
    attachRunProjectAssignment({ webContents: first } as never)
    attachRunProjectAssignment({ webContents: second } as never)
    expect(dispose).toHaveBeenCalledOnce()
    first.emit('destroyed')
    expect(f.handlers.size).toBe(3)
    second.emit('destroyed')
    expect(f.handlers.size).toBe(0)
    dispose.mockRestore()
  })
})
