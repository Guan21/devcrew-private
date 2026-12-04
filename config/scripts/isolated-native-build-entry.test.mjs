import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'

describe('explicit isolated native build entry', () => {
  it.each(['corporate', 'personal', 'unknown'])(
    'refuses %s before invoking the build runner',
    (profile) => {
      const result = spawnSync(
        process.execPath,
        ['config/scripts/run-isolated-native-electron-vite-build.mjs'],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: { ...process.env, ORCA_BUILD_PROFILE: profile, ORCA_BACKGROUND_LAUNCH: '1' }
        }
      )
      expect(result.status).toBe(1)
      expect(result.stderr).toContain(
        process.platform === 'win32' ? 'require the default product profile' : 'require Windows'
      )
      expect(result.stdout).not.toContain('building')
    }
  )
})
