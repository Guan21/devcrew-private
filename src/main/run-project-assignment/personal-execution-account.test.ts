import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  readPersonalExecutionAccount,
  preparePersonalExecutionAccount,
  confirmPersonalExecutionTask
} from './personal-execution-account'

const fixture = vi.hoisted(() => {
  const settings = { activeCodexManagedAccountId: 'managed-a' as string | null }
  const runtime = {
    isHostSystemDefaultRealHome: vi.fn(() => false),
    getSelectedHostAccountCodexHomePath: vi.fn((): string | null => 'E:/managed/account-a'),
    getMirroredHostHomePathForStatus: vi.fn(
      (): { kind: 'ready'; homePath: string | null } | { kind: 'unavailable' } => ({
        kind: 'unavailable'
      })
    ),
    prepareForCodexLaunch: vi.fn(
      (_target: unknown, _environment: unknown): string | null => 'E:/runtime/home'
    ),
    prepareLaunch: vi.fn(() => {
      throw new Error('must not materialize or sync auth')
    }),
    prepareHostCodexHomeForLaunch: vi.fn(() => {
      throw new Error('must not materialize or sync auth')
    })
  }
  const store = { getSettings: vi.fn(() => settings) }
  const profile = { profile: { id: 'local-default' } }
  return {
    settings,
    runtime,
    store,
    profile,
    state: {
      store: store as typeof store | null,
      activeOrcaProfile: profile as typeof profile | null,
      codexRuntimeHome: runtime as typeof runtime | null
    },
    systemHome: vi.fn(() => 'E:/system/.codex'),
    messageBox: vi.fn(async (_window: unknown, _options: { detail: string }) => ({ response: 0 }))
  }
})
vi.mock('../startup/main-process-state', () => ({ mainProcessState: fixture.state }))
vi.mock('../codex/codex-home-paths', () => ({ getSystemCodexHomePath: fixture.systemHome }))
vi.mock('electron', () => ({ dialog: { showMessageBox: fixture.messageBox } }))

beforeEach(() => {
  vi.clearAllMocks()
  fixture.settings.activeCodexManagedAccountId = 'managed-a'
  fixture.state.store = fixture.store
  fixture.state.activeOrcaProfile = fixture.profile
  fixture.state.codexRuntimeHome = fixture.runtime
  fixture.runtime.isHostSystemDefaultRealHome.mockReturnValue(false)
  fixture.runtime.getSelectedHostAccountCodexHomePath.mockReturnValue('E:/managed/account-a')
  fixture.runtime.getMirroredHostHomePathForStatus.mockReturnValue({ kind: 'unavailable' })
  fixture.runtime.prepareForCodexLaunch.mockReturnValue('E:/runtime/home')
  fixture.messageBox.mockResolvedValue({ response: 0 })
})

describe('Personal Main account selection', () => {
  it('pins the selected trusted managed home without mutating account auth', () => {
    expect(readPersonalExecutionAccount({ PATH: 'E:/bin', OMIT: undefined })).toEqual({
      profileId: 'local-default',
      accountId: 'managed-a',
      codexHome: 'E:/managed/account-a',
      environment: { PATH: 'E:/bin' }
    })
    expect(fixture.systemHome).not.toHaveBeenCalled()
    expect(fixture.runtime.prepareLaunch).not.toHaveBeenCalled()
    expect(fixture.runtime.prepareHostCodexHomeForLaunch).not.toHaveBeenCalled()
    expect(fixture.runtime.prepareForCodexLaunch).not.toHaveBeenCalled()
  })

  it('never falls back to system home when the selected managed home is unavailable', () => {
    fixture.runtime.getSelectedHostAccountCodexHomePath.mockReturnValue(null)
    fixture.runtime.isHostSystemDefaultRealHome.mockReturnValue(true)
    expect(readPersonalExecutionAccount({})).toBeNull()
    expect(fixture.systemHome).not.toHaveBeenCalled()
    expect(fixture.runtime.isHostSystemDefaultRealHome).not.toHaveBeenCalled()
  })

  it('requires an explicit system-default route for an unselected account', () => {
    fixture.settings.activeCodexManagedAccountId = null
    expect(readPersonalExecutionAccount({})).toBeNull()
    expect(fixture.systemHome).not.toHaveBeenCalled()
    fixture.runtime.isHostSystemDefaultRealHome.mockReturnValue(true)
    expect(readPersonalExecutionAccount({})).toMatchObject({
      accountId: null,
      codexHome: 'E:/system/.codex'
    })
    expect(fixture.runtime.getSelectedHostAccountCodexHomePath).not.toHaveBeenCalled()
  })

  it('reads the trusted Windows default mirror without preparing or falling back', () => {
    fixture.settings.activeCodexManagedAccountId = null
    fixture.runtime.getMirroredHostHomePathForStatus.mockReturnValue({
      kind: 'ready',
      homePath: 'E:/runtime/home'
    })
    expect(readPersonalExecutionAccount({ PATH: 'E:/bin' })).toMatchObject({
      accountId: null,
      codexHome: 'E:/runtime/home'
    })
    expect(fixture.runtime.isHostSystemDefaultRealHome).toHaveBeenCalledWith({ PATH: 'E:/bin' })
    expect(fixture.runtime.prepareForCodexLaunch).not.toHaveBeenCalled()
    expect(fixture.systemHome).not.toHaveBeenCalled()
    fixture.runtime.getMirroredHostHomePathForStatus.mockReturnValue({
      kind: 'ready',
      homePath: null
    })
    expect(readPersonalExecutionAccount({})).toBeNull()
  })

  it('fails closed on missing context or a home-service exception', () => {
    expect(readPersonalExecutionAccount(null)).toBeNull()
    fixture.state.codexRuntimeHome = null
    expect(readPersonalExecutionAccount({})).toBeNull()
    fixture.state.codexRuntimeHome = fixture.runtime
    fixture.runtime.getSelectedHostAccountCodexHomePath.mockImplementationOnce(() => {
      throw new Error('ownership probe unavailable')
    })
    expect(readPersonalExecutionAccount({})).toBeNull()
    expect(fixture.systemHome).not.toHaveBeenCalled()
  })
})

describe('Personal native task confirmation', () => {
  const window = {} as BrowserWindow
  const confirm = (enabled = () => true) =>
    confirmPersonalExecutionTask(
      window,
      {},
      enabled,
      'Summarize the current project.',
      'E:/projects/actual-root'
    )

  it('shows the actual task, account, physical root and ordinary billing disclosure', async () => {
    fixture.messageBox.mockResolvedValueOnce({ response: 1 })
    expect(await confirm()).toBe(true)
    expect(fixture.messageBox).toHaveBeenCalledWith(
      window,
      expect.objectContaining({
        defaultId: 0,
        cancelId: 0,
        detail: expect.stringContaining('Summarize the current project.')
      })
    )
    const detail = fixture.messageBox.mock.calls[0]?.[1]?.detail
    expect(detail).toContain('E:/projects/actual-root')
    expect(detail).toContain('managed-a')
    expect(detail).toContain('E:/managed/account-a')
    expect(detail).toContain('may charge')
    expect(detail).toContain('60-second')
  })

  it('declines cancellation and never opens a dialog without current authority', async () => {
    expect(await confirm()).toBe(false)
    fixture.messageBox.mockClear()
    expect(await confirm(() => false)).toBe(false)
    fixture.runtime.getSelectedHostAccountCodexHomePath.mockReturnValue(null)
    expect(await confirm()).toBe(false)
    expect(fixture.messageBox).not.toHaveBeenCalled()
  })

  it('prepares the default mirror synchronously before launch issuance, never in confirmation', async () => {
    fixture.settings.activeCodexManagedAccountId = null
    fixture.runtime.getMirroredHostHomePathForStatus.mockReturnValue({
      kind: 'ready',
      homePath: 'E:/runtime/home'
    })
    expect(preparePersonalExecutionAccount({})).toBe(true)
    expect(fixture.runtime.prepareForCodexLaunch).toHaveBeenCalledExactlyOnceWith(
      { runtime: 'host' },
      {}
    )
    fixture.runtime.prepareForCodexLaunch.mockClear()
    fixture.messageBox.mockResolvedValueOnce({ response: 1 })
    expect(await confirm()).toBe(true)
    expect(fixture.runtime.prepareForCodexLaunch).not.toHaveBeenCalled()
    expect(fixture.messageBox.mock.calls[0]?.[1]?.detail).toContain('E:/runtime/home')
  })

  it.each(['throws', 'different-home', 'account-change'])(
    'declines unsafe mirror preparation: %s',
    async (failure) => {
      fixture.settings.activeCodexManagedAccountId = null
      fixture.runtime.getMirroredHostHomePathForStatus.mockReturnValue({
        kind: 'ready',
        homePath: 'E:/runtime/home'
      })
      fixture.runtime.prepareForCodexLaunch.mockImplementationOnce(() => {
        if (failure === 'throws') {
          throw new Error('preparation unavailable')
        }
        if (failure === 'account-change') {
          fixture.settings.activeCodexManagedAccountId = 'managed-b'
        }
        return failure === 'different-home' ? 'E:/other/home' : 'E:/runtime/home'
      })
      expect(preparePersonalExecutionAccount({})).toBe(false)
      expect(fixture.messageBox).not.toHaveBeenCalled()
    }
  )

  it.each(['account', 'profile', 'revoked'])(
    'rejects an approval after a pending %s change',
    async (change) => {
      let enabled = true
      fixture.messageBox.mockImplementationOnce(async () => {
        if (change === 'account') {
          fixture.settings.activeCodexManagedAccountId = 'managed-b'
        }
        if (change === 'profile') {
          fixture.state.activeOrcaProfile = { profile: { id: 'other-profile' } }
        }
        if (change === 'revoked') {
          enabled = false
        }
        return { response: 1 }
      })
      expect(await confirm(() => enabled)).toBe(false)
    }
  )
})
