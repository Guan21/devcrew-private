import assert from 'node:assert/strict'
import test from 'node:test'
import { observeTeamPanel } from './team-panel-observation.mjs'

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
