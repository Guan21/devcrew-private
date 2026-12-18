import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CliInstaller } from './cli-installer'
import { createPackagedMacLauncher, makeFixture } from './cli-installer-test-fixtures'
import { reconcileManagedWslCliRegistrations } from './wsl-cli-registration-reconciliation'
import { WslCliInstaller } from './wsl-cli-installer'

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: () => tmpdir(), getAppPath: () => tmpdir() }
}))

beforeEach(() => {
  vi.stubGlobal('__DEVCREW_INTERNAL_BETA__', true)
})
afterEach(() => {
  vi.unstubAllGlobals()
})

it.each(['darwin', 'win32'] as const)(
  'keeps Beta out of global command registration on %s',
  async (platform) => {
    const fixture = await makeFixture()
    try {
      const resourcesPath = await createPackagedMacLauncher(fixture.root)
      const command = join(fixture.root, 'bin', 'orca')
      const userPathWriter = vi.fn()
      const installer = new CliInstaller({
        ...fixture,
        platform,
        isPackaged: true,
        resourcesPath,
        userPathWriter,
        commandPathOverride: command
      })
      const status = await installer.getStatus()
      expect(status).toMatchObject({
        supported: false,
        state: 'unsupported',
        unsupportedReason: 'launch_mode_unavailable',
        commandPath: null,
        launcherPath: null
      })
      await expect(installer.install()).rejects.toThrow(/Beta/)
      await expect(installer.remove()).resolves.toEqual(status)
      expect(existsSync(command)).toBe(false)
      expect(userPathWriter).not.toHaveBeenCalled()
      expect(existsSync(join(resourcesPath, 'bin', 'orca'))).toBe(true)
      if (platform === 'win32') {
        const wslRunner = vi.fn()
        const guest = new WslCliInstaller({
          platform,
          distro: 'Ubuntu',
          hostInstaller: installer,
          wslRunner
        })
        await expect(guest.install()).rejects.toThrow(/Beta/)
        await expect(guest.remove()).resolves.toMatchObject({ supported: false })
        expect(wslRunner).not.toHaveBeenCalled()
      }
    } finally {
      await rm(fixture.root, { recursive: true, force: true })
    }
  }
)

it('never probes WSL distributions for automatic Beta registration', async () => {
  const listDistros = vi.fn(async () => [])
  await expect(
    reconcileManagedWslCliRegistrations({
      platform: 'win32',
      isPackaged: true,
      userDataPath: tmpdir(),
      listDistros
    })
  ).resolves.toEqual([])
  expect(listDistros).not.toHaveBeenCalled()
})
