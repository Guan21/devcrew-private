import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { getDefaultUserDataPath } from './metadata'

it('reads the Beta profile from packaged CLI metadata while retaining an explicit profile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'beta-metadata-'))
  const file = join(dir, 'package.json')
  try {
    vi.stubEnv('APPDATA', dir)
    vi.stubEnv('ORCA_USER_DATA_PATH', undefined)
    vi.stubEnv('DEVCREW_INTERNAL_BETA', '1')
    for (const marker of [undefined, false, 'true']) {
      writeFileSync(file, JSON.stringify({ devcrewInternalBeta: marker }))
      expect(getDefaultUserDataPath('win32', dir, file)).toBe(join(dir, 'orca'))
    }
    writeFileSync(file, JSON.stringify({ devcrewInternalBeta: true }))
    expect(getDefaultUserDataPath('win32', dir, file)).toBe(join(dir, 'DevCrew Beta'))
    expect(getDefaultUserDataPath('darwin', dir, file)).toBe(
      join(dir, 'Library', 'Application Support', 'DevCrew Beta')
    )
    vi.stubEnv('ORCA_USER_DATA_PATH', join(dir, 'explicit'))
    expect(getDefaultUserDataPath('win32', dir, file)).toBe(join(dir, 'explicit'))
  } finally {
    vi.unstubAllEnvs()
    rmSync(dir, { recursive: true, force: true })
  }
})
