import { EventEmitter } from 'node:events'
import { describe, expect, it, vi, beforeEach } from 'vitest'

const calls = vi.hoisted(() => ({
  open: vi.fn(),
  message: vi.fn(),
  save: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  verify: vi.fn(() => true),
  profile: vi.fn(() => 'default'),
  parent: vi.fn(async () => 'C:\\exports'),
  stat: vi.fn(async () => ({ isDirectory: () => true, isSymbolicLink: () => false }))
}))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  dialog: {
    showOpenDialog: calls.open,
    showMessageBox: calls.message,
    showSaveDialog: calls.save
  }
}))
vi.mock('../shared/corporate-build-profile', () => ({ getOrcaBuildProfile: calls.profile }))
vi.mock('./github/project-source-window-document', () => ({
  verifyProjectSourceWindowDocument: calls.verify
}))
vi.mock('./offline-context-file-selection', () => ({ readOfflineContextFile: calls.read }))
vi.mock('./manual-context-handoff-file', () => ({
  exportApprovedManualContextHandoffFile: calls.write
}))
vi.mock('node:fs/promises', () => ({ realpath: calls.parent, lstat: calls.stat }))

import {
  exportNativeOfflineContext,
  readLocalContextProject,
  revokeNativeContextExport
} from './offline-context-native-export'
import type { BrowserWindow } from 'electron'
import type { Store } from './persistence'

function fixtures() {
  let revoke: () => void = () => {}
  const repo = { id: 'repo-a', kind: 'git', path: 'C:\\repo' }
  const project = { id: 'project-a', sourceRepoIds: ['repo-a'] }
  const setup = {
    projectId: 'project-a',
    hostId: 'local',
    repoId: 'repo-a',
    path: repo.path,
    setupState: 'ready'
  }
  const store = {
    getProjects: () => [project],
    getRepos: () => [repo],
    getProjectHostSetups: () => [setup],
    getSettings: () => ({ localWindowsRuntimeDefault: { kind: 'windows-host' } }),
    subscribeBeforeMutations: (listener: () => void) => {
      revoke = listener
      return vi.fn()
    }
  } as unknown as Store
  const contents = Object.assign(new EventEmitter(), { session: {}, mainFrame: {} })
  const window = Object.assign(new EventEmitter(), {
    webContents: contents
  }) as unknown as BrowserWindow
  return { store, window, repo, setup, project, revoke: () => revoke() }
}

beforeEach(() => {
  vi.clearAllMocks()
  calls.parent.mockResolvedValue('C:\\exports')
  calls.verify.mockReturnValue(true)
  calls.profile.mockReturnValue('default')
  calls.open.mockResolvedValue({ canceled: false, filePaths: ['C:\\events.json'] })
  calls.read.mockResolvedValue({
    sha256: 'a'.repeat(64),
    snapshot: {
      projectId: 'project-a',
      tasks: [
        {
          projectId: 'project-a',
          taskId: 'task-1',
          changedFiles: [],
          evidenceRefs: [],
          observedSignals: { failedTest: false }
        }
      ]
    }
  })
  calls.message.mockResolvedValue({ response: 1 })
  calls.save.mockResolvedValue({ canceled: false, filePath: 'C:\\exports\\context.json' })
  calls.write.mockImplementation(async (_preview, read) => {
    expect(read()).not.toBeNull()
    return { ok: true, pin: { sha256: 'b'.repeat(64) } }
  })
})

describe('native offline Context export consent', () => {
  it('denies a case-only redirected destination before confirmation or publication', async () => {
    calls.parent.mockResolvedValue('C:\\EXPORTS')
    const { window, store } = fixtures()
    await exportNativeOfflineContext(window, store)
    expect(calls.write).not.toHaveBeenCalled()
    expect(
      calls.message.mock.calls.some(([, options]) => options.title === 'Confirm local export')
    ).toBe(false)
  })

  it('requires native scope and exact-byte preview confirmation before writing', async () => {
    const { window, store } = fixtures()
    await exportNativeOfflineContext(window, store)
    expect(calls.write).toHaveBeenCalledTimes(1)
    const preview = calls.message.mock.calls.find(
      ([, options]) => options.title === 'Review Context handoff'
    )
    expect(preview?.[1].detail).toContain('manual_unverified')
    expect(
      calls.message.mock.calls.find(([, options]) => options.title === 'Confirm local export')?.[1]
        .detail
    ).toContain('Git')
  })

  it('cancels without saving or acquiring a file when the native picker is cancelled', async () => {
    calls.open.mockResolvedValue({ canceled: true, filePaths: [] })
    const { window, store } = fixtures()
    await exportNativeOfflineContext(window, store)
    expect(calls.read).not.toHaveBeenCalled()
    expect(calls.write).not.toHaveBeenCalled()
  })

  it('revokes a pending dialog before any file write', async () => {
    const { window, store } = fixtures()
    calls.save.mockImplementation(async () => {
      revokeNativeContextExport(window)
      return { canceled: false, filePath: 'C:\\exports\\context.json' }
    })
    await exportNativeOfflineContext(window, store)
    expect(calls.write).not.toHaveBeenCalled()
  })

  it('rejects catalog mutation or foreign document after the picker awaits', async () => {
    const fixture = fixtures()
    calls.open.mockImplementation(async () => {
      fixture.revoke()
      return { canceled: false, filePaths: ['C:\\events.json'] }
    })
    await exportNativeOfflineContext(fixture.window, fixture.store)
    expect(calls.read).not.toHaveBeenCalled()
    calls.verify.mockReturnValue(false)
    await exportNativeOfflineContext(fixture.window, fixture.store)
    expect(calls.write).not.toHaveBeenCalled()
  })

  it('refuses remote, paired, WSL, missing and cross-Project mappings', () => {
    const fixture = fixtures()
    expect(readLocalContextProject(fixture.store, 'project-a')).not.toBeNull()
    expect(readLocalContextProject(fixture.store, 'project-b')).toBeNull()
    fixture.setup.hostId = 'ssh:remote'
    expect(readLocalContextProject(fixture.store, 'project-a')).toBeNull()
    fixture.setup.hostId = 'local'
    fixture.repo.path = '\\\\wsl.localhost\\Ubuntu\\repo'
    expect(readLocalContextProject(fixture.store, 'project-a')).toBeNull()
  })

  it('refuses Corporate before showing a picker and expires after native preview', async () => {
    const { window, store } = fixtures()
    calls.profile.mockReturnValue('corporate')
    await exportNativeOfflineContext(window, store)
    expect(calls.open).not.toHaveBeenCalled()
    calls.profile.mockReturnValue('default')
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-25T08:00:00.000Z'))
    calls.save.mockImplementation(async () => {
      clock.mockReturnValue(Date.parse('2026-11-25T08:16:00.000Z'))
      return { canceled: false, filePath: 'C:\\exports\\context.json' }
    })
    try {
      await exportNativeOfflineContext(window, store)
      expect(calls.write).not.toHaveBeenCalled()
    } finally {
      clock.mockRestore()
    }
  })
})
