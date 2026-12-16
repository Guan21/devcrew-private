import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { observeTeamPanel, readTeamStatus, watchRenderer } from './team-panel-observation.mjs'

function fixture({
  closed = false,
  dialog = false,
  selected = 'true',
  visible = true,
  broken = false
} = {}) {
  return {
    isClosed: () => closed,
    getByRole: (key, opts) => ({
      count: async () => {
        if (broken) {
          throw new Error('private error')
        }
        return key === 'dialog' && dialog ? 1 : 0
      },
      getAttribute: async (attr) => {
        assert.equal(key, 'tab')
        assert.equal(opts.name, 'Team')
        assert.equal(attr, 'aria-selected')
        return selected
      },
      isVisible: async () => visible
    })
  }
}

test('reports only fixed causes without clicking or changing tabs', async () => {
  for (const [state, expected] of [
    [{ closed: true }, 'MAP_CLOSED'],
    [{ dialog: true }, 'MAP_DIALOG'],
    [{ selected: 'false' }, 'MAP_INACTIVE'],
    [{ selected: null }, 'MAP_TAB_UNKNOWN'],
    [{ visible: false }, 'MAP_HIDDEN'],
    [{}, 'MAP_VISIBLE_LATE'],
    [{ broken: true }, 'MAP_INSPECTION_FAILED']
  ]) {
    assert.equal(await observeTeamPanel(fixture(state)), expected)
  }
})

test('only polls again for an explicit busy status', async () => {
  const replies = [{ error: 'busy' }, { error: 'denied' }, { mode: 'connected' }]
  const delays = []
  const invoke = async (command) => {
    assert.deepEqual(command, { type: 'status' })
    return replies.shift()
  }
  const state = await readTeamStatus(invoke, async (ms) => delays.push(ms))
  assert.deepEqual(state, { error: 'denied' })
  assert.deepEqual(delays, [150])
  assert.equal(replies.length, 1)
})

test('separates guest renderer loss from status failure without exposing app errors', () => {
  const page = new EventEmitter()
  const main = {}
  page.mainFrame = () => main
  page.isClosed = () => false
  const observed = watchRenderer(page)
  page.emit('framenavigated', {})
  expectCode('CALL', 'private text')
  expectCode('CONTEXT', 'Execution context was destroyed')
  expectCode('BRIDGE', 'LAN_BRIDGE_MISSING')
  expectCode('BUSY', 'Busy')
  expectCode('TIMEOUT', 'Deadline')
  page.emit('framenavigated', main)
  expectCode('NAVIGATED', 'private text')
  page.emit('crash')
  expectCode('CRASH', 'private text')
  function expectCode(code, message) {
    assert.equal(observed(new Error(message)), code)
  }
})
