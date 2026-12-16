import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import {
  connectionStatus,
  checkAccessDisplay,
  observeDiscovery,
  observeRendererExit,
  guestDiagnostics,
  desktopOutput,
  sampleGuest,
  failureStage,
  observeTeamPanel,
  readTeamStatus,
  watchRenderer,
  canSendHandoff,
  checkIncomingHandoff
} from './team-panel-observation.mjs'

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

test('handoff requires the current recipient and session, without extra fields', () => {
  const recipientId = 'a'.repeat(24)
  const action = {
    type: 'handoff',
    teamId: 'team',
    sessionId: 'current',
    recipientId,
    taskId: 'two',
    targetAgent: 'codex',
    intent: 'test'
  }
  const state = {
    mode: 'hosting',
    role: 'host',
    teamId: 'team',
    collaboration: { sessionId: 'current', peers: [recipientId] },
    members: [{ id: recipientId, role: 'reviewer', online: true }]
  }
  assert(canSendHandoff(action, state))
  for (const change of [
    { extra: 1 },
    { recipientId: 'b'.repeat(24) },
    { teamId: 'other' },
    { sessionId: 'stale' },
    { targetAgent: 'claude' },
    { intent: 'review' },
    { taskId: 'one' }
  ]) {
    assert(!canSendHandoff({ ...action, ...change }, state))
  }
  assert(!canSendHandoff(action, { ...state, error: 'busy' }))
  assert(!canSendHandoff(action, { ...state, role: 'member' }))
  assert(!canSendHandoff(action, { ...state, members: [] }))
})

test('checks both handoff references and the copy button without clicking', async () => {
  const seen = []
  const region = { getByRole: (role, options) => [role, options.name], getByText: (value) => value }
  const panel = {
    getByRole: (role, options) => {
      assert.deepEqual([role, options.name], ['region', 'Task handoffs'])
      return region
    }
  }
  const expect = (target) => ({ toBeVisible: async () => seen.push(target) })
  await checkIncomingHandoff(panel, expect, ['ref-one', 'ref-two'])
  assert.deepEqual(seen, [['button', 'Copy for Codex'], 'ref-one', 'ref-two'])
})

test('waits for disconnect before certifying handoff removal', async () => {
  const seen = []
  const panel = { getByRole: (role, options) => options.name, getByText: (value) => value }
  const expect = (target) => ({
    toBeVisible: async () => seen.push(target),
    toHaveCount: async (n) => seen.push([target, n])
  })
  await checkIncomingHandoff(panel, expect, ['one', 'two'], true)
  assert.deepEqual(seen, ['Reconnect', ['Task handoffs', 0], ['one', 0], ['two', 0]])
})

test('discovery failures expose only renderer, panel or setup state', async () => {
  assert.equal(await observeDiscovery(fixture(), 'CRASH'), 'RENDERER_CRASH')
  assert.equal(await observeDiscovery(fixture({ dialog: true }), 'CALL'), 'MAP_DIALOG')
  for (const state of ['BUSY', 'ALERT', 'ABSENT', 'VISIBLE_LATE']) {
    const page = fixture()
    const role = page.getByRole
    page.getByRole = (what, options) =>
      what === 'tabpanel'
        ? {
            isVisible: async () => true,
            locator: () => ({ count: async () => Number(state === 'BUSY') }),
            getByRole: () => ({
              count: async () => Number(state === 'ALERT'),
              isVisible: async () => state === 'VISIBLE_LATE'
            })
          }
        : role(what, options)
    assert.equal(await observeDiscovery(page, 'CALL'), `SETUP_${state}`)
  }
})

test('keeps only the first fixed Electron renderer exit classification', async () => {
  for (const reason of [
    'oom',
    'crashed',
    'killed',
    'memory-eviction',
    'abnormal-exit',
    'private detail'
  ]) {
    const webContents = new EventEmitter()
    const bound = {
      evaluateHandle: async (install) => {
        const result = install({ webContents })
        return { evaluate: async (read) => read(result) }
      }
    }
    const app = { browserWindow: async () => bound }
    const read = await observeRendererExit(app, {})
    assert.equal(await read(), 'unobserved')
    webContents.emit(
      'render-process-gone',
      {},
      { reason, exitCode: 123, message: 'not-for-report' }
    )
    webContents.emit('render-process-gone', {}, { reason: 'clean-exit' })
    assert.equal(await read(), reason === 'private detail' ? 'other' : reason)
  }
})

test('reports the original stage when a failed discovery could not see the panel', () => {
  const child = { exitCode: null, signalCode: null }
  const page = { isClosed: () => false }
  const classify = (key) =>
    failureStage(key, new Error('Deadline'), child, page, '2', () => 'CRASH')
  assert.equal(classify('DISCOVERY_READY'), 'DISCOVERY_READY')
  assert.equal(classify('BEFORE_NATIVE_WINDOW'), 'WINDOW_DEADLINE')
  assert.equal(classify('STATUS'), 'STATUS_CLIENT_CRASH')
  assert.equal(classify('DIALOG_IPC'), 'DIALOG_IPC')
  child.signalCode = 'SIGKILL'
  assert.equal(classify('DIALOG_IPC'), 'APP_EXITED')
  assert.equal(classify('STATUS'), 'STATUS_CLIENT_EXITED')
})

test('captures only resource buckets, bounded OOM change and the first renderer crash stage', async () => {
  const page = new EventEmitter()
  let time = 100,
    stage = 'LAUNCH',
    oom = 10,
    mem = 2200
  const sample = () =>
    sampleGuest(
      (file) =>
        file === '/proc/vmstat'
          ? `oom_kill ${oom}\nprivate 45`
          : `MemAvailable:  ${mem * 1024} kB\n`,
      () => ({ bavail: 384, bsize: 4096 })
    )
  const probe = guestDiagnostics(
    () => stage,
    async (work) => work(),
    () => time,
    sample
  )
  try {
    await probe.attach({}, page)
    time += 7200
    stage = 'INPUT'
    oom++
    mem = 75
    page.emit('crash')
    time += 12000
    stage = 'DISCOVERY_READY'
    mem = 340
    page.emit('crash')
    assert.deepEqual(await probe.read(), {
      rendererExit: 'observer-unavailable',
      guest: {
        elapsedSeconds: 19,
        crashSeconds: 7,
        crashStage: 'INPUT',
        oomKillDelta: 1,
        minAvailableMiB: 64,
        minShmMiB: 1
      }
    })
  } finally {
    probe.stop()
  }
})

test('distinguishes absent observer, timeout and no observed exit without reporting arbitrary content', async () => {
  const makeWindow = async () => ({
    evaluateHandle: async (install) => {
      const value = install({ webContents: new EventEmitter() })
      return { evaluate: async (fn) => fn(value) }
    }
  })
  for (const [timeout, reason] of [
    [3000, 'registration-timeout'],
    [2000, 'read-timeout'],
    [0, 'unobserved']
  ]) {
    const probe = guestDiagnostics(
      () => 'WINDOW',
      async (work, ms) => {
        if (ms === timeout) {
          throw new Error('Deadline')
        }
        return work()
      },
      () => 0,
      () =>
        sampleGuest(
          () => {
            throw new Error('private')
          },
          () => {
            throw new Error('private')
          }
        )
    )
    try {
      assert.deepEqual(await probe.read(), {
        rendererExit: 'not-registered',
        guest: { elapsedSeconds: 0 }
      })
      await probe.attach({ browserWindow: makeWindow }, new EventEmitter())
      assert.deepEqual(await probe.read(), { rendererExit: reason, guest: { elapsedSeconds: 0 } })
    } finally {
      probe.stop()
    }
  }
})

test('desktop frames use flow control and monotonic sequence across restart and quit', async () => {
  const lines = [],
    acks = []
  const output = desktopOutput(
    (line) => lines.push(line),
    async () => {
      const [_, message, index] = lines.at(-1).split(' ')
      const ack = `ACK ${message} ${index}`
      acks.push(ack)
      return ack
    }
  )
  await output({ ready: true })
  await output({ demo: '任'.repeat(1750) })
  await output({ restarted: true })
  await output({ stopped: true })
  assert(lines.every((line) => line.endsWith('\n') && Buffer.byteLength(line) <= 512))
  assert.equal(lines.length - acks.length, 4)
  assert.match(lines[0], /^DC1 1 0 /)
  assert.match(lines.at(-2), /^DC1 3 0 /)
  assert.match(lines.at(-1), /^DC1 4 0 /)
  await assert.rejects(output({ data: 'x'.repeat(262144) }))
  const invalid = desktopOutput(
    () => {},
    async () => 'ACK 1 2'
  )
  await assert.rejects(invalid({ data: 'x'.repeat(4096) }))
})

test('reports bounded Linux renderer wait categories without diagnostic text', async () => {
  for (const [code, expected] of [
    [132, 'SIGILL'],
    [133, 'SIGTRAP'],
    [134, 'SIGABRT'],
    [135, 'SIGBUS'],
    [137, 'SIGKILL'],
    [139, 'SIGSEGV'],
    [256, 'EXIT'],
    [123, 'OTHER'],
    [-1, undefined]
  ]) {
    const webContents = new EventEmitter()
    const win = {
      evaluateHandle: async (install) => {
        const obj = install({ webContents })
        return { evaluate: async (read) => read(obj) }
      }
    }
    let signature
    const read = await observeRendererExit({ browserWindow: async () => win }, {}, (value) => {
      signature = value
    })
    webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: code })
    assert.equal(await read(), 'crashed')
    assert.equal(signature, expected)
  }
})

test('connection polls preserve every role assertion and avoid sending a full map', () => {
  const id = 'a'.repeat(24)
  const members = [
    { id, name: 'Test client', role: 'reviewer', online: true, lastSeenAt: 1735000000123 }
  ]
  const projectId = `lan-${id}-37acfea3-2922-492c-8067-d72cf5a22aac`
  const state = {
    mode: 'connected',
    deviceId: id,
    role: 'reviewer',
    snapshot: { projectId, tasks: [{ name: 'ignored'.repeat(700) }] },
    recentEvents: [{ private: 'unused' }],
    inbox: []
  }
  assert.throws(() => connectionStatus({ ...state, accessHistory: {} }))
  assert.throws(() => connectionStatus({ ...state, members }))
  const client = connectionStatus(state)
  assert.deepEqual(JSON.parse(JSON.stringify(client)), {
    mode: 'connected',
    deviceId: id,
    role: 'reviewer',
    snapshot: { projectId }
  })
  const host = connectionStatus({ ...state, mode: 'hosting', members, role: 'host' })
  assert.deepEqual(host.members, members)
  assert.equal(connectionStatus({ mode: 'disconnected', error: 'denied' }).error, 'denied')
  assert.equal(connectionStatus({ mode: 'reconnecting' }).snapshot, undefined)
  assert(Buffer.byteLength(JSON.stringify(state)) > 4096)
  for (const value of [client, host]) {
    assert(Buffer.byteLength(JSON.stringify(value)) <= 288)
  }
})

test('host access display requires the exact role, actor and authentication times', async () => {
  const deviceId = 'a'.repeat(24),
    operatorId = 'b'.repeat(24)
  const row = (role, sequence) => ({
    role,
    sequence,
    deviceId,
    operatorId,
    recordedAt: 1000 + sequence
  })
  for (const revoked of [false, true]) {
    const entries = [row('reviewer', 5), row('member', 3)]
    if (revoked) {
      entries.unshift(row(null, 8))
    }
    const seen = []
    const locator = (path) => ({
      locator: (part) => locator(`${path}/${part}`),
      getByRole: (role, options) => locator(`${path}/${role}-${options.name}`),
      getAttribute: async () => null,
      click: async () => seen.push(`${path}/clicked`),
      nth: (n) => locator(`${path}/${n}`),
      path
    })
    const expect = ({ path }) => ({
      toHaveCount: async (n) => seen.push(`${path}/${n}`),
      toHaveAttribute: async (k, value) => seen.push(`${path}/${k}/${value}`),
      toHaveText: async (value) => seen.push(`${path}/${value}`),
      toBeVisible: async () => seen.push(`${path}/visible`)
    })
    const state = {
      mode: 'hosting',
      role: 'host',
      snapshot: { projectId: 'test' },
      accessHistory: { entries, projectId: 'test', hasMore: false },
      members: revoked ? [] : [{ id: deviceId, lastSeenAt: 2345 }]
    }
    await checkAccessDisplay(locator('team'), expect, state, revoked)
    await assert.rejects(
      checkAccessDisplay(locator('team'), expect, { ...state, role: 'reviewer' }, revoked)
    )
    await assert.rejects(
      checkAccessDisplay(
        locator('team'),
        expect,
        { ...state, snapshot: { projectId: 'foreign' } },
        revoked
      )
    )
    const checks = seen.join(' ')
    assert(checks.includes('data-access-sequence/5'))
    assert(checks.includes('data-access-role/reviewer'))
    assert(checks.includes('data-access-role/member'))
    assert(checks.includes(`data-access-operator]/${operatorId}`))
    assert(checks.includes(`data-access-device]/${deviceId}`))
    assert(checks.includes(`datetime/${new Date(1005).toISOString()}`))
    assert.equal(checks.includes('data-access-action/revoke'), revoked)
    assert.equal(checks.includes(`datetime/${new Date(2345).toISOString()}`), !revoked)
  }
})
