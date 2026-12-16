import { createRequire } from 'node:module'
import { afterEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const file = require.resolve('../electron-builder.config.cjs')
const { createMacBuildCompatibility } = require('./mac-build-compatibility.cjs')

function config(extra = {}) {
  vi.stubEnv('DEVCREW_INTERNAL_BETA', '1')
  for (const [name, value] of Object.entries(extra)) {
    vi.stubEnv(name, value)
  }
  delete require.cache[file]
  return require(file)
}

afterEach(() => {
  vi.unstubAllEnvs()
  delete require.cache[file]
})

describe('DevCrew internal Beta packaging', () => {
  it('separates install and data identity and prevents publishing or shared registrations', () => {
    const beta = config()
    expect(beta.appId).toBe('dev.devcrew.beta')
    expect(beta.productName).toBe('DevCrew Beta')
    expect(beta.extraMetadata).toMatchObject({
      name: 'devcrew-beta',
      productName: 'DevCrew Beta',
      version: '1.4.197-beta.1'
    })
    expect(beta.win.executableName).toBe('DevCrew Beta')
    expect(beta.nsis.include).toBeUndefined()
    expect(beta.nsis.runAfterFinish).toBe(false)
    expect(beta.protocols ?? []).toEqual([])
    expect(beta.mac.fileAssociations ?? []).toEqual([])
    expect(beta.publish).toBeNull()
    expect(beta.win.verifyUpdateCodeSignature).not.toBe(false)
    expect(beta.nsis.artifactName).toContain('beta')
    expect(beta.dmg.artifactName).toContain('beta')
  })
  it('does not advertise stable build compatibility on Mac', () => {
    expect(
      createMacBuildCompatibility({
        version: '1.4.197-beta.1',
        commit: 'abc123',
        architecture: 'arm64',
        appId: 'dev.devcrew.beta'
      }).appId
    ).toBe('dev.devcrew.beta')
  })
  it.each([
    ['ORCA_MAC_RELEASE', '1'],
    ['ORCA_BUILD_PROFILE', 'corporate'],
    ['ORCA_WIN_ADHOC', '1'],
    ['ORCA_LOCAL_BUILD_VERSION', '2.0.1']
  ])('rejects conflicting %s settings', (key, value) => {
    expect(() => config({ [key]: value })).toThrow(/internal beta/i)
  })
  it('keeps the existing desktop identity outside the beta channel', () => {
    const normal = config({ DEVCREW_INTERNAL_BETA: undefined })
    expect(normal.productName).toBe('DevCrew')
    expect(normal.appId).toBe('com.stablyai.orca')
    expect(normal.nsis.include).toContain('orca-installer-hooks')
  })
})
