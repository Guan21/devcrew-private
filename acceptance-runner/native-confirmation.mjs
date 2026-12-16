const confirmationErrors = new Set(
  [
    'BAD_REQUEST PEER PROCESS TREE_LIMIT',
    'TREE_PENDING REGISTRY_COUNT_FAILED WINDOW_COUNT_FAILED TREE_COUNT_FAILED',
    'REGISTRY_NULL_CHILD WINDOW_NULL_CHILD TREE_NULL_CHILD WINDOW_LIMIT',
    'DEPTH_LIMIT COUNT_LIMIT REGISTRY_LIMIT WINDOW_COUNT',
    'DUPLICATE UNEXPECTED_CONTROL EMPTY_CONTROL OTHER_ROLE',
    'BUTTON_ACTION NATIVE_UNREADABLE NATIVE_NOT_FOUND EXECUTABLE',
    'PARENT WINDOW_OWNER NODE_OWNER TITLE',
    'LABELS BUTTON PROFILE ACTION',
    'AMBIGUOUS MISMATCH UNAVAILABLE TIMEOUT REJECTED'
  ]
    .join(' ')
    .split(' ')
)

// A Unix stream can split either line. Keep a single reader across the handshake.
export async function confirmCommand(socket, child, exe, action, invoke, observe) {
  let failed = false
  let timedOut = false
  const messages = socket[Symbol.asyncIterator]()
  const phase = (name, live) => {
    if (!failed) observe(name, live)
  }
  function fail(name, live) {
    phase(name, live)
    failed = true
    throw new Error('Native confirmation unavailable')
  }
  async function line() {
    let text = ''
    while (!text.includes('\n')) {
      const part = await messages.next().catch(() => fail(timedOut ? 'DIALOG_WAIT' : 'DIALOG_IO'))
      if (part.done) fail(timedOut ? 'DIALOG_WAIT' : 'DIALOG_EOF')
      text += part.value.toString('utf8')
      if (text.length >= 1024) fail('DIALOG_FRAME')
    }
    if (text.indexOf('\n') !== text.length - 1) fail('DIALOG_FRAME')
    return text
  }
  phase('DIALOG_HANDSHAKE')
  socket.setTimeout(31000, () => {
    timedOut = true
    socket.destroy()
  })
  if ((await line()) !== 'READY\n') fail('DIALOG_FRAME')
  if (child.exitCode !== null || child.signalCode !== null) fail('APP_EXITED')
  phase('DIALOG_REPLY')
  socket.write(JSON.stringify({ pid: child.pid, action, exe, launch: child.spawnargs }) + '\n')
  let confirmed = false
  const approval = line().then((text) => {
    let answer
    try {
      answer = JSON.parse(text)
    } catch {
      fail('DIALOG_FRAME')
    }
    if (answer?.ok !== true || answer.reason !== 'CONFIRMED') {
      fail(
        confirmationErrors.has(answer?.reason) ? 'DIALOG_' + answer.reason : 'DIALOG_FAILED',
        answer?.live
      )
    }
    confirmed = true
    phase('DIALOG_RESULT')
  })
  const request = invoke(action).then(
    (result) => {
      if (
        !confirmed &&
        result.mode === 'idle' &&
        ['busy', 'invalid', 'denied', 'unavailable'].includes(result.error)
      ) {
        fail('EARLY_' + result.error.toUpperCase())
      }
      return result
    },
    () => fail('DIALOG_IPC')
  )
  const [, state] = await Promise.all([approval, request])
  return state
}
