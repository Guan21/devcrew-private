import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectPersonalExecutionProfile } from './personal-execution-profile'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))
function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-execution-')))
  roots.push(root)
  const directory = join(root, 'profiles', 'local-default')
  mkdirSync(directory, { recursive: true })
  const dataFile = join(directory, 'orca-data.json')
  writeFileSync(dataFile, '{}')
  const input = {
    packaged: true,
    buildProfile: 'default',
    platform: process.platform === 'win32' ? 'win32' : 'darwin',
    serve: false,
    relayStatus: 'offline',
    pairedCount: 0,
    userData: root,
    environmentUserData: root,
    canonicalUserData: root,
    profileUserData: root,
    storeFile: dataFile,
    active: {
      activeProfileId: 'local-default',
      id: 'local-default',
      kind: 'local',
      profileDirectory: directory,
      dataFile
    }
  }
  return { root, input }
}
describe('installed Personal execution profile', () => {
  it('derives profile storage and the runtime database from the normal user data root', () => {
    const { root, input } = fixture()
    expect(inspectPersonalExecutionProfile(input)).toEqual({
      root,
      database: join(root, 'orchestration.db')
    })
  })
  it.each([
    { packaged: false },
    { buildProfile: 'corporate' },
    { platform: 'linux' },
    { serve: true },
    { relayStatus: 'connected' },
    { pairedCount: 1 },
    { pairedCount: null }
  ])('rejects an ineligible runtime %j', (override) => {
    const { input } = fixture()
    expect(inspectPersonalExecutionProfile({ ...input, ...override })).toBeNull()
  })
  it('rejects another profile, store, or user data root rather than falling back', () => {
    const { input } = fixture(),
      other = fixture()
    for (const override of [
      { active: { ...input.active, id: 'cloud-profile' } },
      { active: { ...input.active, kind: 'cloud-linked' } },
      { storeFile: other.input.storeFile },
      { canonicalUserData: other.root },
      { environmentUserData: other.root },
      { profileUserData: other.root }
    ]) {
      expect(inspectPersonalExecutionProfile({ ...input, ...override })).toBeNull()
    }
  })
  it('does not fold case on a case-sensitive platform', () => {
    const { input } = fixture()
    expect(
      inspectPersonalExecutionProfile({
        ...input,
        platform: 'darwin',
        storeFile: input.storeFile.toUpperCase()
      })
    ).toBeNull()
  })
})
