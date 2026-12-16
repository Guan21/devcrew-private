import assert from 'node:assert/strict'
import test from 'node:test'
import { createConnection, createServer } from 'node:net'
import { once } from 'node:events'
import { confirmCommand } from './native-confirmation.mjs'

async function probe(parts, invoke = async () => ({ mode: 'idle' })) {
  const stages = []
  let calls = 0
  const writes = []
  const socket = {
    setTimeout() {},
    write(line) {
      writes.push(JSON.parse(line))
    },
    async *[Symbol.asyncIterator]() {
      for (const part of parts) {
        if (part instanceof Error) throw part
        yield Buffer.from(part)
      }
    }
  }
  const action = { type: 'discover' }
  const child = { pid: 9, exitCode: null, signalCode: null, spawnargs: ['exe'] }
  const state = await confirmCommand(
    socket,
    child,
    'exe',
    action,
    async (input) => {
      calls++
      return invoke(input)
    },
    (stage) => stages.push(stage)
  ).catch(() => null)
  return { calls, writes, stage: stages.at(-1), state }
}

const ok = '{"ok":true,"reason":"CONFIRMED"}\n'

test('waits for a complete handshake, invokes once and requires explicit confirmation', async () => {
  const result = await probe(['REA', 'DY\n', ok.slice(0, 8), ok.slice(8)])
  assert.equal(result.calls, 1)
  assert.deepEqual(result.writes, [
    { pid: 9, action: { type: 'discover' }, exe: 'exe', launch: ['exe'] }
  ])
  assert.deepEqual(result.state, { mode: 'idle' })
  for (const data of [['READY'], ['READY\nextra'], ['NO\n']]) {
    const failed = await probe(data)
    assert.equal(failed.calls, 0)
    assert.equal(failed.state, null)
  }
})

test('fails closed on lost, malformed and denied confirmations and never forwards raw messages', async () => {
  for (const [part, stage] of [
    ['', 'DIALOG_EOF'],
    [new Error('private'), 'DIALOG_IO'],
    ['secret\n', 'DIALOG_FRAME'],
    ['{"ok":false,"reason":"secret"}\n', 'DIALOG_FAILED'],
    ['{"ok":true,"reason":"DENIED"}\n', 'DIALOG_FAILED'],
    ['{"ok":false,"reason":"TIMEOUT"}\n', 'DIALOG_TIMEOUT']
  ]) {
    const result = await probe(['READY\n', part])
    assert.equal(result.state, null)
    assert.equal(result.calls, 1)
    assert.equal(result.stage, stage)
  }
})

test('separates IPC failure from an unreadable dialog and does not resubmit', async () => {
  const result = await probe(['READY\n', ok], async () => {
    throw new Error('private')
  })
  assert.equal(result.calls, 1)
  assert.equal(result.stage, 'DIALOG_IPC')
  assert.equal(result.state, null)
})

test(
  'handles a fragmented handshake on a live stream before the IPC reply',
  { timeout: 5000 },
  async () => {
    const server = createServer((peer) => {
      peer.write('REA')
      setTimeout(() => peer.write('DY\n'), 30)
      peer.once('data', () => peer.end(ok))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const socket = createConnection(server.address().port, '127.0.0.1')
    try {
      await once(socket, 'connect')
      const phases = []
      const child = { pid: 1, exitCode: null, signalCode: null, spawnargs: [] }
      const result = await confirmCommand(
        socket,
        child,
        'exe',
        { type: 'discover' },
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 60))
          return { mode: 'idle' }
        },
        (phase) => phases.push(phase)
      )
      assert.deepEqual(result, { mode: 'idle' })
      assert.deepEqual(phases, ['DIALOG_HANDSHAKE', 'DIALOG_REPLY', 'DIALOG_RESULT'])
    } finally {
      socket.destroy()
      server.close()
    }
  }
)
