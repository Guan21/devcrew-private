import assert from 'node:assert/strict'
import test from 'node:test'
import { exerciseMap, mapStages } from './harness-map.mjs'
import { stageNames } from './harness-flow.mjs'

function fixture({ wrongView, missingRoute = false, staleReturn = false, leak = false } = {}) {
  const run = 'run_qa-123'
  const stages = {}
  const clicks = []
  let inMap = false
  const node = (name) => ({
    name,
    keyboard: { press: async (key) => assert.equal(key, 'Escape') },
    getByRole: (_, options) => node(options.name),
    first: () => node(name),
    getByText: (value, options) => {
      assert(options.exact)
      const identity = name === wrongView ? `${run}_other` : run
      assert([identity, 'make', 'verify', '2 / 2', 'a'.repeat(64)].includes(value))
      return node(value)
    },
    locator: node,
    click: async () => {
      clicks.push(name)
      if (name === 'Open target in Project Map' || name === 'Project Map') {
        inMap = true
      }
      if (name === 'Close DevCrew Project Map' && !staleReturn) {
        inMap = false
      }
    }
  })
  const expect = ({ name }) => ({
    toHaveCount: async () => {},
    toBeVisible: async () => {
      if (name === 'Close DevCrew Project Map') {
        assert(inMap && !missingRoute)
      }
      if (name === 'Project Map') {
        assert(!inMap)
      }
    },
    toHaveAttribute: async () => assert(!(inMap && name === 'Project Map')),
    toContainText: async (value) => assert(['dispatch1', 'dispatch2'].includes(value)),
    not: { toContainText: async (value) => assert(!(leak ? run : 'LAN Team').includes(value)) }
  })
  const stage = async (key, work) => {
    stages[key] = 'FAIL'
    await work()
    stages[key] = 'PASS'
  }
  const options = {
    page: node('page'),
    expect,
    stage,
    checkHidden: async () => {},
    worktreeId: 'fixture',
    dispatches: ['dispatch1', 'dispatch2'],
    executionDigest: 'a'.repeat(64),
    run
  }
  return { stages, clicks, options }
}

test('register all installed map stages and never start hosting or join a team', async () => {
  const { stages, clicks, options } = fixture()
  await exerciseMap(options)
  assert.deepEqual(Object.keys(stages), mapStages)
  assert.deepEqual(stageNames.slice(-mapStages.length), mapStages)
  assert.deepEqual(clicks, [
    'Open target in Project Map',
    'Activity',
    'Progress',
    'Task evidence',
    'Team',
    'Close DevCrew Project Map',
    'Project Map',
    'Task evidence'
  ])
})

test('a different run with the expected prefix fails independently of the other panels', async () => {
  const { stages, options } = fixture({ wrongView: '[data-harness-map="progress"]' })
  await assert.rejects(exerciseMap(options))
  assert.equal(stages.mapProgress, 'FAIL')
  assert.equal(stages.mapActivity, 'PASS')
  assert.equal(stages.mapEvidence, 'PASS')
  assert.equal(stages.mapTeamIdle, 'PASS')
})

test('fail if the idle team panel exposes the personal run', async () => {
  const { stages, options } = fixture({ leak: true })
  await assert.rejects(exerciseMap(options))
  assert.equal(stages.mapTeamIdle, 'FAIL')
})

test('an unavailable titlebar control fails without erasing independent map verdicts', async () => {
  const { stages, options } = fixture({ missingRoute: true })
  await assert.rejects(exerciseMap(options))
  assert.equal(stages.mapRoute, 'FAIL')
  for (const name of [
    'mapPersonal',
    'mapArchitecture',
    'mapActivity',
    'mapProgress',
    'mapEvidence'
  ]) {
    assert.equal(stages[name], 'PASS')
  }
})

test('reject a titlebar action that leaves the full-page map mounted', async () => {
  const { stages, options } = fixture({ staleReturn: true })
  await assert.rejects(exerciseMap(options))
  assert.equal(stages.mapBack, 'FAIL')
})
