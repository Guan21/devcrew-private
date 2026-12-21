import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getDefaultPersistedState } from '../../../shared/constants'
import type { PersistedState } from '../../../shared/persisted-state-types'
import { normalizeLoadedGlobalSettings } from './normalize-loaded-global-settings'
import { prepareLoadedProfileSettings } from './prepare-loaded-profile-settings'
import { prepareLoadedTerminalSettings } from './prepare-loaded-terminal-settings'

vi.mock(import('node:os'), async (original) => ({
  ...(await original()),
  homedir: vi.fn()
}))

function legacyProfile() {
  const home = mkdtempSync(join(tmpdir(), 'devcrew-brand-'))
  onTestFinished(() => rmSync(home, { recursive: true, force: true }))
  vi.mocked(homedir).mockReturnValue(home)
  const legacy = join(home, 'orca', 'workspaces')
  const current = join(home, 'devcrew', 'workspaces')
  const parsed = getDefaultPersistedState(home)
  delete parsed.settings._devcrewBrandDefaultsMigrated
  parsed.settings.workspaceDir = legacy
  parsed.settings.showMobileButton = true
  return { home, legacy, current, parsed }
}

function load(parsed: PersistedState) {
  const save = vi.fn()
  const terminal = prepareLoadedTerminalSettings(parsed, save)
  const profile = prepareLoadedProfileSettings(parsed, terminal.defaults, save)
  return { settings: normalizeLoadedGlobalSettings(parsed, terminal, profile), save }
}

it.each(['absent', 'empty'])(
  'keeps an ambiguous saved path even if the legacy directory is %s',
  (kind) => {
    const { legacy, current, parsed } = legacyProfile()
    if (kind === 'empty') {
      mkdirSync(legacy, { recursive: true })
    }
    const { settings, save } = load(parsed)
    expect(save).toHaveBeenCalled()
    expect(settings.workspaceDir).toBe(legacy)
    expect(load({ ...parsed, settings }).settings.workspaceDir).toBe(legacy)
    expect(existsSync(legacy)).toBe(kind === 'empty')
    expect(existsSync(current)).toBe(false)
  }
)

it('keeps a used workspace directory and all existing files in place', () => {
  const { legacy, current, parsed } = legacyProfile()
  mkdirSync(legacy, { recursive: true })
  const marker = join(legacy, '.existing-work')
  writeFileSync(marker, 'original')
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
  expect(readFileSync(marker, 'utf8')).toBe('original')
  expect(existsSync(current)).toBe(false)
})

it('keeps the configured root if it cannot be read as a directory', () => {
  const { home, legacy, parsed } = legacyProfile()
  mkdirSync(join(home, 'orca'))
  writeFileSync(legacy, 'not a directory')
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
})

it('preserves a custom workspace directory, even if missing', () => {
  const { home, parsed } = legacyProfile()
  const custom = join(home, 'custom', 'workspaces')
  parsed.settings.workspaceDir = custom
  expect(load(parsed).settings.workspaceDir).toBe(custom)
})

it('preserves the old default for an existing repository', () => {
  const { home, legacy, parsed } = legacyProfile()
  parsed.repos.push({
    id: 'repo',
    path: join(home, 'app'),
    displayName: 'app',
    badgeColor: '',
    addedAt: 1
  })
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
})

it('preserves the old default for a folder-only workspace', () => {
  const { home, legacy, parsed } = legacyProfile()
  parsed.folderWorkspaces.push({
    id: 'folder',
    projectGroupId: 'group',
    name: 'docs',
    folderPath: join(home, 'docs'),
    linkedTask: null,
    comment: '',
    isArchived: false,
    isUnread: false,
    isPinned: false,
    sortOrder: 0,
    lastActivityAt: 1,
    createdAt: 1,
    updatedAt: 1
  })
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
})

it('resets the mobile shortcut once and respects an explicit opt-in on reload', () => {
  const { legacy, parsed } = legacyProfile()
  const { settings } = load(parsed)
  expect(settings.showMobileButton).toBe(false)
  expect(settings._devcrewBrandDefaultsMigrated).toBe(true)
  settings.showMobileButton = true
  settings.workspaceDir = legacy
  const reloaded = load({ ...parsed, settings: JSON.parse(JSON.stringify(settings)) })
  expect(reloaded.settings.showMobileButton).toBe(true)
  expect(reloaded.settings.workspaceDir).toBe(legacy)
})

it('keeps an explicitly selected old spelling with directory history', () => {
  const { legacy, parsed } = legacyProfile()
  parsed.settings.workspaceDirHistory = [{ path: '/custom', nestWorkspaces: true }]
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
})

it('retains the workspace root and restorable session even when a checkout is offline', () => {
  const { legacy, parsed } = legacyProfile()
  const id = `a::${join(legacy, 'repo', 'feature')}`
  parsed.workspaceSession.activeWorktreeId = id
  const previous = JSON.stringify(parsed.workspaceSession)
  expect(load(parsed).settings.workspaceDir).toBe(legacy)
  expect(JSON.stringify(parsed.workspaceSession)).toBe(previous)
})
