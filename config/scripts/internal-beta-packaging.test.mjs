import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { buildWindowsIcoFromPng } from './trim-windows-icon-source.mjs'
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
  it('ships matching DevCrew artwork in the Windows and macOS icon containers', () => {
    const beta = config()
    const resource = (file) => readFileSync(new URL(`../../${file}`, import.meta.url))
    const base = resource('resources/build/icon.png')
    expect(beta.directories.buildResources).toBe('resources/build')
    expect(beta.mac.icon).toBe('resources/build/icon.icns')
    const ico = resource('resources/build/icon.ico')
    const generated = buildWindowsIcoFromPng(base)
    const frameAt = (bytes, index) => {
      const entry = 6 + 16 * index
      const start = bytes.readUInt32LE(entry + 12)
      return PNG.sync.read(bytes.subarray(start, start + bytes.readUInt32LE(entry + 8)))
    }
    expect(ico.readUInt16LE(4)).toBe(6)
    for (let i = 0; i < 6; i++) {
      const actual = frameAt(ico, i)
      const expected = frameAt(generated, i)
      expect([actual.width, actual.height]).toEqual([expected.width, expected.height])
      expect(actual.data.equals(expected.data)).toBe(true)
    }
    const icns = resource(beta.mac.icon)
    expect(icns.toString('ascii', 0, 4)).toBe('icns')
    expect(icns.readUInt32BE(4)).toBe(icns.length)
    const sizes = {}
    for (let offset = 8; offset < icns.length;) {
      const type = icns.toString('ascii', offset, offset + 4)
      const length = icns.readUInt32BE(offset + 4)
      expect(length).toBeGreaterThan(8)
      expect(offset + length).toBeLessThanOrEqual(icns.length)
      const data = icns.subarray(offset + 8, offset + length)
      const frame = PNG.sync.read(data)
      expect(frame.width).toBe(frame.height)
      sizes[type] = frame.width
      if (type === 'ic10') {
        expect(data.equals(base)).toBe(true)
      }
      offset += length
    }
    expect(sizes).toEqual({
      icp4: 16,
      ic11: 32,
      icp5: 32,
      ic12: 64,
      icp6: 64,
      ic07: 128,
      ic13: 256,
      ic08: 256,
      ic14: 512,
      ic09: 512,
      ic10: 1024
    })
  })

  it('separates install and data identity and prevents publishing or shared registrations', () => {
    const beta = config()
    expect(beta.appId).toBe('dev.devcrew.beta')
    expect(beta.productName).toBe('DevCrew Beta')
    expect(beta.extraMetadata).toMatchObject({
      name: 'devcrew-beta',
      productName: 'DevCrew Beta',
      version: '1.4.197-beta.4'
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
        version: '1.4.197-beta.4',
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
