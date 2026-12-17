import assert from 'node:assert/strict'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { createRoleSampler } from './candidate-roles.mjs'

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
