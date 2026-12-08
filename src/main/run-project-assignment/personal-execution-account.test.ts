import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrowserWindow } from 'electron'
import {
  readPersonalExecutionAccount,
  confirmPersonalExecutionTask
} from './personal-execution-account'

const fixture = vi.hoisted(() => {
  const settings = { activeCodexManagedAccountId: 'managed-a' as string | null }
  const runtime = {
    isHostSystemDefaultRealHome: vi.fn(() => false),
    getSelectedHostAccountCodexHomePath: vi.fn((): string | null => 'E:/managed/account-a'),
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
})
