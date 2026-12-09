import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { initOrcaProfilePaths } from '../orca-profiles/profile-storage-paths'
import {
  readPersonalExecutionProfile,
  afterPersonalExecutionProfilePersistence
} from './personal-execution-main-profile'

const f = vi.hoisted(() => ({
  root: '',
  dataFile: '',
  registryReady: true,
  active: null as ReturnType<typeof ensureActiveOrcaProfile> | null,
  store: null as { runtime: { readonly dataFile: string } } | null,
  flush: vi.fn<() => Promise<void>>(async () => {})
}))
vi.mock('electron', () => ({ app: { isPackaged: true, getPath: () => f.root } }))
vi.mock('../../shared/app-environment', () => ({
  getAppEnvironment: () => ({ getPath: () => f.root })
}))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => f.root
}))
vi.mock('../orca-profiles/profile-persistence-deadline', () => ({
  flushActiveProfileBeforeFileMutation: () => f.flush()
}))
vi.mock('../startup/main-process-state', () => ({
  mainProcessState: {
    get activeOrcaProfile() {
      return f.active
    },
    isServeMode: false,
    desktopRelayStatus: 'offline',
    runtimeRpc: { getDeviceRegistry: () => (f.registryReady ? { listDevices: () => [] } : null) },
    get store() {
      return f.store
    }
  }
}))

const roots: string[] = [],
  disposals: (() => void)[] = []
const build = globalThis as { __ORCA_BUILD_PROFILE__?: unknown }
const previousBuild = build.__ORCA_BUILD_PROFILE__
beforeEach(() => {
  vi.clearAllMocks()
  build.__ORCA_BUILD_PROFILE__ = 'default'
  f.root = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-profile-startup-')))
  roots.push(f.root)
  initOrcaProfilePaths()
  f.active = ensureActiveOrcaProfile(f.root)
  f.dataFile = f.active.dataFile
  f.store = {
    runtime: {
      get dataFile() {
        return f.dataFile
      }
    }
  }
  f.registryReady = true
  f.flush.mockResolvedValue(undefined)
})
afterEach(() => {
  disposals.splice(0).forEach((dispose) => dispose())
  roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }))
  build.__ORCA_BUILD_PROFILE__ = previousBuild
})

describe.skipIf(!['win32', 'darwin'].includes(process.platform))(
  'fresh Personal profile persistence readiness',
  () => {
    it('keeps admission denied until the real new-profile data file exists, then installs once', async () => {
      expect(existsSync(f.dataFile)).toBe(false)
      expect(readPersonalExecutionProfile()).toBeNull()
      let persist!: () => void
      f.flush.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            persist = () => {
              writeFileSync(f.dataFile, '{}')
              resolve()
            }
          })
      )
      const install = vi.fn()
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, install))
      expect(install).not.toHaveBeenCalled()
      persist()
      await Promise.resolve()
      await Promise.resolve()
      expect(readPersonalExecutionProfile()).toEqual({
        root: f.root,
        database: join(f.root, 'orchestration.db')
      })
      expect(install).toHaveBeenCalledTimes(1)
    })

    it('does not flush an incoherent store or a non-Personal build', async () => {
      f.dataFile = join(f.root, 'another-store.json')
      const install = vi.fn()
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, install))
      await Promise.resolve()
      expect(f.flush).not.toHaveBeenCalled()
      expect(install).not.toHaveBeenCalled()
      f.dataFile = f.active!.dataFile
      build.__ORCA_BUILD_PROFILE__ = 'corporate'
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, install))
      expect(f.flush).not.toHaveBeenCalled()
    })

    it.each(['disposed', 'context', 'profile'])(
      'does not install after pending %s change',
      async (change) => {
        let persist!: () => void,
          current = true
        f.flush.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              persist = resolve
            })
        )
        const install = vi.fn(),
          dispose = afterPersonalExecutionProfilePersistence(() => current, install)
        disposals.push(dispose)
        if (change === 'disposed') {
          dispose()
        }
        if (change === 'context') {
          current = false
        }
        if (change === 'profile') {
          f.active = { ...f.active!, profile: { ...f.active!.profile } }
        }
        writeFileSync(f.dataFile, '{}')
        persist()
        await Promise.resolve()
        await Promise.resolve()
        expect(install).not.toHaveBeenCalled()
      }
    )

    it('does not turn a rejected flush or missing durable file into readiness', async () => {
      f.flush.mockRejectedValueOnce(new Error('disk unavailable'))
      const install = vi.fn()
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, install))
      await Promise.resolve()
      await Promise.resolve()
      expect(install).not.toHaveBeenCalled()
      expect(readPersonalExecutionProfile()).toBeNull()
    })

    it('still refuses a fulfilled barrier that produced no actual data file', async () => {
      const install = vi.fn()
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, install))
      await Promise.resolve()
      await Promise.resolve()
      expect(install).not.toHaveBeenCalled()
      expect(readPersonalExecutionProfile()).toBeNull()
    })

    it('shares the actual Store barrier across repeated registrations without duplicate callbacks', async () => {
      let persist!: () => void
      f.flush.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            persist = resolve
          })
      )
      const first = vi.fn(),
        second = vi.fn()
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, first))
      disposals.push(afterPersonalExecutionProfilePersistence(() => true, second))
      expect(f.flush).toHaveBeenCalledTimes(1)
      writeFileSync(f.dataFile, '{}')
      persist()
      await Promise.resolve()
      await Promise.resolve()
      expect(first).toHaveBeenCalledTimes(1)
      expect(second).toHaveBeenCalledTimes(1)
    })
  }
)
