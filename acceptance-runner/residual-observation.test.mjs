import assert from 'node:assert/strict'
import test from 'node:test'
import { resolve } from 'node:path'
import { measureImages } from './residual-observation.mjs'
const exe = resolve('private', 'DevCrew Beta.exe')
const fixture = {
  isWindowsProcessTableAvailable: () => true,
  isWindowsProcessStartTimeAvailable: () => true,
  readWindowsProcessIdentityTableFresh: async () => [
    { pid: process.pid, name: 'node.exe' },
    ...[1, 2, 3].map((pid) => ({ pid, name: 'DevCrew Beta.exe', creationTimeMs: 7 }))
  ],
  readWindowsProcessImageSnapshot: async (pid, stamp) => {
    assert.equal(stamp, 7)
    return pid === 3
      ? { status: 'unavailable' }
      : {
          status: 'available',
          imagePath: pid === 1 ? exe : resolve('elsewhere', 'DevCrew Beta.exe')
        }
  }
}
test('distinguish exact installed images without recording names, PIDs or paths', async () => {
  const result = await measureImages(fixture, exe)
  assert.deepEqual(result, { status: 'observed', installed: 1, elsewhere: 1, unverified: 1 })
})
test('never call a missing image reader or treat an unreadable table as empty', async () => {
  for (const patch of [
    { isWindowsProcessTableAvailable: () => false },
    { isWindowsProcessStartTimeAvailable: () => false },
    { readWindowsProcessIdentityTableFresh: async () => [] }
  ]) {
    assert.deepEqual(await measureImages({ ...fixture, ...patch }, exe), { status: 'unavailable' })
  }
})
