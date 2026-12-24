import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createRoleSampler, expectedBetaVersion } from './candidate-roles.mjs'

const exe = resolve('install', 'DevCrew Beta.exe')
const relocated = resolve('daemon-host', 'DevCrew Beta.exe')
const rows = [
  {
    pid: 101,
    creationTimeMs: 123,
    name: 'DevCrew Beta.exe',
    command: '"private-name" --type=crashpad-handler --database=private'
  },
  {
    pid: 102,
    creationTimeMs: 124,
    name: 'DevCrew Beta.exe',
    command: '"elsewhere" "private/daemon-entry.js" --pid-record private'
  },
  { pid: 103, creationTimeMs: 125, name: 'DevCrew Beta.exe', command: '--type=utility --private' },
  { pid: 104, creationTimeMs: 126, name: 'other.exe', command: '--type=renderer' }
]
function fixture() {
  const paths = [exe, relocated, join('unrelated', 'DevCrew Beta.exe')]
  return {
    isWindowsProcessTableAvailable: () => true,
    isWindowsProcessStartTimeAvailable: () => true,
    readWindowsProcessTableFresh: async () => [
      { pid: process.pid, name: 'node.exe', creationTimeMs: 77 },
      ...rows
    ],
    readWindowsProcessImageSnapshot: async (pid, stamp) => ({
      status: 'available',
      imagePath: paths[pid - 101],
      pid,
      creationTimeMs: stamp
    })
  }
}
test('only fixed roles and repeat observations from the two exact candidate paths leave memory', async () => {
  const f = fixture(),
    sample = createRoleSampler(f, exe, relocated)
  const first = await sample()
  assert.deepEqual(first, {
    status: 'observed',
    installed: ['crashpad'],
    relocated: ['daemon'],
    unverified: 0,
    matchedInitial: 0
  })
  assert.equal((await sample()).matchedInitial, 1)
  f.readWindowsProcessImageSnapshot = async (pid, stamp) => ({
    status: 'available',
    imagePath: exe,
    pid,
    creationTimeMs: stamp + 1
  })
  assert.deepEqual(await sample(), {
    status: 'observed',
    installed: [],
    relocated: [],
    unverified: 3,
    matchedInitial: 0
  })
})
test('do not substitute an empty snapshot or echo a native exception', async () => {
  for (const patch of [
    { isWindowsProcessTableAvailable: () => false },
    { readWindowsProcessTableFresh: async () => [] },
    {
      readWindowsProcessTableFresh: async () => {
        throw new Error('private')
      }
    }
  ]) {
    assert.deepEqual(await createRoleSampler({ ...fixture(), ...patch }, exe, relocated)(), {
      status: 'unavailable'
    })
  }
})
test('ambiguous command lines stay unknown and may not inject categories', async () => {
  const f = fixture()
  f.readWindowsProcessTableFresh = async () => [
    { pid: process.pid, name: 'node.exe' },
    { ...rows[0], command: 'abc --type=private' }
  ]
  const first = await createRoleSampler(f, exe, relocated)()
  assert.deepEqual(first.installed, ['unknown'])
  assert(!JSON.stringify(first).includes('private'))
})

test('only compare the relocated daemon at a valid pre-uninstall checkpoint', async () => {
  const f = fixture(),
    sample = createRoleSampler(f, exe, relocated)
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'unverifiable')
  await sample('beforeUninstall')
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'same')
  const baseline = await f.readWindowsProcessTableFresh()
  f.readWindowsProcessTableFresh = async () => [baseline[0], { ...rows[1], creationTimeMs: 125 }]
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'different')
  f.readWindowsProcessTableFresh = async () => [baseline[0]]
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'not-observed')
  f.readWindowsProcessTableFresh = async () => [baseline[0], { ...rows[1], command: 'private' }]
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'unverifiable')
  f.readWindowsProcessTableFresh = async () => baseline
  f.readWindowsProcessImageSnapshot = async () => ({ status: 'unavailable' })
  const result = await sample('afterRemoval')
  assert.equal(result.relocatedIdentity, 'unverifiable')
  assert.doesNotMatch(JSON.stringify(result), /private|pid|creationTime|DevCrew|\.exe/)
})

test('a failed baseline invalidates older comparisons', async () => {
  const f = fixture(),
    sample = createRoleSampler(f, exe, relocated)
  await sample('beforeUninstall')
  f.isWindowsProcessTableAvailable = () => false
  await sample('beforeUninstall')
  f.isWindowsProcessTableAvailable = () => true
  assert.equal((await sample('afterRemoval')).relocatedIdentity, 'unverifiable')
})

test('keep the historical Windows checks distinct from the Beta 6 candidate', () => {
  assert.equal(expectedBetaVersion('bcd5676791bb1c52bc2209c1c7e04c7511756168'), '1.4.197-beta.1')
  assert.equal(expectedBetaVersion('d3f716574c6014a8d81b3c24cc1e72dd40281270'), '1.4.197-beta.2')
  assert.equal(expectedBetaVersion('fcde2e9992e30ecc23153cc8a7558750d7ba36e5'), '1.4.197-beta.3')
  assert.equal(expectedBetaVersion('e3e22d3a33958686e3d5fc03f800484f1a7367bb'), '1.4.197-beta.5')
  assert.equal(expectedBetaVersion('a'.repeat(40)), '1.4.197-beta.6')
  assert.equal(expectedBetaVersion('3b3bda5e7595cdf476827fa9e67b7a2f4689fda3'), '1.4.197-beta.4')
})
