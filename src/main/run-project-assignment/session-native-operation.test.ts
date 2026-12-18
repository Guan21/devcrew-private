import { afterEach, expect, it, vi } from 'vitest'
import { attachSessionNativeOperation } from './session-native-operation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { SessionNativeOperation } from './session-native-operation-contracts'

const close: (() => void)[] = []
afterEach(() => {
  for (const dispose of close.splice(0)) {
    dispose()
  }
})
function fixture() {
  let document: object | null = {}
  let now = performance.now()
  const proof = {
    projectId: 'p',
    workspaceId: 'w',
    canonicalRoot: 'E:/root',
    grantId: 'g',
    ownershipEpoch: 'e',
    sessionId: 's',
    expiresAt: performance.now() + 60000
  }
  const capture = {
    checkCurrent: () => true,
    checkCapturedCurrent: () => true,
    identities: () => ({
      coordinator: { terminalHandle: 'c' },
      agent: { terminalHandle: 'a', origin: { ptyId: 'a' } }
    }),
    dispose: vi.fn()
  }
  const ports = {
    mayStart: vi.fn(() => true),
    childCurrent: vi.fn(() => true),
    verifyChild: vi.fn(async (_op: SessionNativeOperation) => {}),
    reserve: vi.fn((_op: SessionNativeOperation) => capture),
    create: vi.fn(async () => {}),
    createRecords: vi.fn(() => ({ task: { id: 't' }, run: { id: 'r' } })),
    checkRecords: vi.fn(() => true),
    wait: vi.fn(async () => {}),
    commit: vi.fn((ledger: object) => ({ ...ledger, dispatch: { id: 'd' } })),
    recordAttempt: vi.fn(),
    send: vi.fn(async (_op: unknown, options: { beforeWrite: (id: string) => void }) => {
      options.beforeWrite('a')
      options.beforeWrite('a')
      return { prompt: { stages: ['input_accepted'] } }
    }),
    observe: vi.fn(async () => {}),
    retire: vi.fn(() => ({ status: 'RETIRED' })),
    readProof: vi.fn(() => ({ availability: 'NOT_PROVEN' }))
  }
  const source = { current: () => proof, subscribe: () => () => {} }
  const allowSubmit = vi.fn((_op: SessionNativeOperation, _requestId: string) => true)
  const evidence = vi.fn((_op: unknown) => {})
  const controller = attachSessionNativeOperation(
    {
      createPreAllocatedTerminalHandle: vi.fn(() => `term_${Math.random()}`)
    } as unknown as OrcaRuntimeService,
    {
      source,
      document: { current: () => document },
      enabled: () => true,
      now: () => now,
      allowSubmit,
      recordEvidence: evidence,
      ports: ports as never
    }
  )
  close.push(controller.dispose)
  return {
    controller,
    ports,
    allowSubmit,
    evidence,
    expire: () => {
      now = proof.expiresAt
    },
    navigate: () => {
      document = {}
    },
    scope: { projectId: 'p', workspaceId: 'w' }
  }
}
it('prepare performs no dispatch, attempt registration or input', async () => {
  const f = fixture()
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'PREPARED' })
  expect(f.ports.create).toHaveBeenCalledTimes(2)
  expect(f.ports.commit).not.toHaveBeenCalled()
  expect(f.ports.send).not.toHaveBeenCalled()
  expect(f.ports.recordAttempt).not.toHaveBeenCalled()
})

it('denies start permission before reservation even if child evidence claims current', async () => {
  const f = fixture()
  f.ports.mayStart.mockReturnValue(false)
  expect(await f.controller.prepare(f.scope)).toMatchObject({
    state: 'BLOCKED',
    reason: 'ISOLATED_CHILD_PREFLIGHT_UNPROVEN'
  })
  expect(f.ports.reserve).not.toHaveBeenCalled()
  expect(f.ports.create).not.toHaveBeenCalled()
  expect(f.ports.verifyChild).not.toHaveBeenCalled()
})

it('waits for the same operation child after both spawns and before any records', async () => {
  const f = fixture()
  let finish!: () => void
  f.ports.verifyChild.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  const pending = f.controller.prepare(f.scope)
  await vi.waitFor(() => expect(f.ports.verifyChild).toHaveBeenCalledTimes(1))
  expect(f.ports.create).toHaveBeenCalledTimes(2)
  expect(f.ports.createRecords).not.toHaveBeenCalled()
  expect(f.ports.wait).not.toHaveBeenCalled()
  finish()
  expect(await pending).toMatchObject({ state: 'PREPARED' })
  const op = f.ports.reserve.mock.calls[0]![0]
  expect(f.ports.verifyChild).toHaveBeenCalledWith(op)
  expect(f.ports.childCurrent).toHaveBeenCalledWith(op)
})

it.each(['missing', 'expired', 'revoked', 'cleanup-unknown'] as const)(
  'rejects %s child verification without records or input',
  async (failure) => {
    const f = fixture()
    f.ports.verifyChild.mockImplementationOnce(async () => {
      if (failure === 'expired') {
        f.expire()
      } else if (failure === 'revoked') {
        f.controller.revoke()
      } else {
        f.ports.childCurrent.mockReturnValue(false)
      }
    })
    if (failure === 'cleanup-unknown') {
      f.ports.retire.mockImplementationOnce(() => {
        throw new Error('unknown cleanup')
      })
    }
    const result = await f.controller.prepare(f.scope)
    expect(result.state).toBe(
      failure === 'expired'
        ? 'EXPIRED'
        : failure === 'revoked'
          ? 'REVOKED'
          : failure === 'cleanup-unknown'
            ? 'QUARANTINED'
            : 'FAILED'
    )
    expect(f.ports.retire).toHaveBeenCalledTimes(1)
    expect(f.ports.createRecords).not.toHaveBeenCalled()
    expect(f.ports.wait).not.toHaveBeenCalled()
    expect(f.ports.commit).not.toHaveBeenCalled()
    expect(f.ports.recordAttempt).not.toHaveBeenCalled()
    expect(f.ports.send).not.toHaveBeenCalled()
  }
)

it('checks the exact operation and consumed request at every Submit boundary', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  await f.controller.submit(prepared.operationRef!)
  const calls = f.allowSubmit.mock.calls
  expect(calls.length).toBeGreaterThanOrEqual(7)
  const [op, requestId] = calls[0]!
  expect(op).toBe(f.ports.reserve.mock.calls[0]![0])
  expect(requestId).toEqual(expect.any(String))
  expect(op.requestId).toBe(requestId)
  expect(op.consumed).toBe(true)
  expect(calls.every(([candidate, request]) => candidate === op && request === requestId)).toBe(
    true
  )
})

it('denies a permit for another request before dispatch and never refunds consumption', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  f.allowSubmit.mockImplementation((_op, requestId) => requestId === 'foreign-request')
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'REAL_TURN_NOT_AUTHORIZED'
  })
  expect(f.ports.commit).not.toHaveBeenCalled()
  expect(f.ports.send).not.toHaveBeenCalled()
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'ALREADY_CONSUMED'
  })
})

it('retires an aborted child wait without waiting for late evidence or adopting it later', async () => {
  const f = fixture()
  let finish!: () => void
  f.ports.verifyChild.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  const pending = f.controller.prepare(f.scope)
  await vi.waitFor(() => expect(f.ports.verifyChild).toHaveBeenCalled())
  f.controller.revoke()
  expect(await pending).toMatchObject({ state: 'REVOKED' })
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  expect(f.ports.createRecords).not.toHaveBeenCalled()
  finish()
  await Promise.resolve()
  expect(f.controller.read('p')).toMatchObject({ state: 'REVOKED' })
  expect(f.ports.createRecords).not.toHaveBeenCalled()
})

it('keeps child verification current at each write and retains paste on withdrawal', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  let writes = 0
  f.ports.send.mockImplementationOnce(async (_op, options) => {
    options.beforeWrite('a')
    writes++
    f.ports.childCurrent.mockReturnValue(false)
    options.beforeWrite('a')
    writes++
    return {} as never
  })
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({ state: 'REVOKED' })
  expect(writes).toBe(1)
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'ALREADY_CONSUMED'
  })
})

it('rejects replacing the consumed request during readiness even if policy returns true', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  const op = f.ports.reserve.mock.calls[0]![0]
  f.ports.wait.mockImplementationOnce(async () => {
    op.requestId = 'foreign-request'
  })
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'REAL_TURN_NOT_AUTHORIZED'
  })
  expect(f.ports.commit).not.toHaveBeenCalled()
  expect(f.ports.recordAttempt).not.toHaveBeenCalled()
  expect(f.ports.send).not.toHaveBeenCalled()
})

it('handles a child producer that synchronously revokes and rejects', async () => {
  const f = fixture()
  f.ports.verifyChild.mockImplementationOnce(() => {
    f.controller.revoke()
    return Promise.reject(new Error('child receipt rejected'))
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'REVOKED' })
  expect(f.ports.createRecords).not.toHaveBeenCalled()
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
})
it('consumes submit synchronously once and sends only Main fixed input', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  const first = f.controller.submit(prepared.operationRef!)
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'ALREADY_CONSUMED'
  })
  await first
  expect(f.ports.commit).toHaveBeenCalledTimes(1)
  expect(f.ports.send).toHaveBeenCalledTimes(1)
})
it('revokes while readiness is pending and refuses late completion', async () => {
  const f = fixture()
  let finish!: () => void
  f.ports.wait.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve
      })
  )
  const pending = f.controller.prepare(f.scope)
  await vi.waitFor(() => expect(f.ports.wait).toHaveBeenCalled())
  f.controller.revoke()
  finish()
  expect(await pending).toMatchObject({ state: 'REVOKED' })
  expect(f.ports.send).not.toHaveBeenCalled()
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
})
it('checks original document after awaited readiness', async () => {
  const f = fixture()
  f.ports.wait.mockImplementationOnce(async () => {
    f.navigate()
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({
    availability: 'NOT_PROVEN',
    state: 'REVOKED'
  })
  expect(f.ports.commit).not.toHaveBeenCalled()
})
it('revocation between paste and Enter prevents the second write', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  let writes = 0
  f.ports.send.mockImplementationOnce(async (_op, options) => {
    options.beforeWrite('a')
    writes++
    f.controller.revoke()
    options.beforeWrite('a')
    writes++
    return {} as never
  })
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({ state: 'REVOKED' })
  expect(writes).toBe(1)
})
it('blocks unproven environment before any process creation', async () => {
  const f = fixture()
  f.ports.mayStart.mockReturnValue(false)
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'BLOCKED' })
  expect(f.ports.create).not.toHaveBeenCalled()
})

it('reports the final quarantine when denied submission cannot retire safely', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  f.allowSubmit.mockReturnValue(false)
  f.ports.retire.mockReturnValue({ status: 'QUARANTINED' })
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({ state: 'QUARANTINED' })
  expect(f.ports.send).not.toHaveBeenCalled()
})

it('reports evidence failure after a blocked preflight from the final state', async () => {
  const f = fixture()
  f.ports.mayStart.mockReturnValue(false)
  f.evidence.mockImplementation(() => {
    throw new Error('evidence unavailable')
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'QUARANTINED' })
  expect(f.ports.create).not.toHaveBeenCalled()
})

it('retires captured resources when the final prepare evidence write fails', async () => {
  const f = fixture()
  const failure = new Error('evidence unavailable')
  f.evidence.mockImplementation(() => {
    throw failure
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({
    state: 'QUARANTINED',
    reason: 'EVIDENCE_WRITE_FAILED'
  })
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  const op = f.ports.reserve.mock.calls[0]![0]
  expect(op.failures).toContain(failure)
  expect(op.capture?.dispose).toHaveBeenCalledTimes(1)
  f.controller.revoke()
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  expect(f.controller.read('p')).toMatchObject({ state: 'QUARANTINED' })
  expect(f.controller.canAuthorize()).toBe(false)
  expect(f.ports.send).not.toHaveBeenCalled()
})

it('does not retry uncertain quarantine cleanup on later revoke or disposal', async () => {
  const f = fixture()
  f.evidence.mockImplementation(() => {
    throw new Error('evidence unavailable')
  })
  f.ports.retire.mockImplementation(() => {
    throw new Error('cleanup outcome unknown')
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'QUARANTINED' })
  f.controller.revoke()
  f.controller.dispose()
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  expect(f.controller.canAuthorize()).toBe(false)
})

it('denies Submit policy before readiness and never refunds its request', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  f.ports.wait.mockClear()
  f.allowSubmit.mockReturnValue(false)
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    state: 'FAILED',
    reason: 'REAL_TURN_NOT_AUTHORIZED'
  })
  expect(f.ports.wait).not.toHaveBeenCalled()
  expect(f.ports.commit).not.toHaveBeenCalled()
  expect(f.ports.recordAttempt).not.toHaveBeenCalled()
  expect(f.ports.send).not.toHaveBeenCalled()
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  f.allowSubmit.mockReturnValue(true)
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'ALREADY_CONSUMED'
  })
})

it('rejects a foreign operation reference without consuming the prepared operation', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  expect(await f.controller.submit(`${prepared.operationRef}-foreign`)).toMatchObject({
    reason: 'INVALID_REFERENCE'
  })
  expect(f.ports.commit).not.toHaveBeenCalled()
  expect(f.ports.send).not.toHaveBeenCalled()
  expect(f.controller.read('p')).toMatchObject({
    state: 'PREPARED',
    operationRef: prepared.operationRef
  })
  await f.controller.submit(prepared.operationRef!)
  expect(f.ports.commit).toHaveBeenCalledTimes(1)
  expect(f.ports.send).toHaveBeenCalledTimes(1)
})

it('rejects a grant at its exact expiry before preflight or reservation', async () => {
  const f = fixture()
  f.expire()
  expect(await f.controller.prepare(f.scope)).toMatchObject({
    state: 'EXPIRED',
    reason: 'GRANT_EXPIRED'
  })
  expect(f.ports.mayStart).not.toHaveBeenCalled()
  expect(f.ports.reserve).not.toHaveBeenCalled()
  expect(f.ports.create).not.toHaveBeenCalled()
})

it.each(['prepare', 'submit'] as const)(
  'retires expiry during %s readiness before dispatch, attempt or input',
  async (stage) => {
    const f = fixture()
    const prepared = stage === 'submit' ? await f.controller.prepare(f.scope) : undefined
    f.ports.wait.mockImplementationOnce(async () => f.expire())
    const result = prepared
      ? await f.controller.submit(prepared.operationRef!)
      : await f.controller.prepare(f.scope)
    expect(result).toMatchObject({ state: 'EXPIRED', reason: 'GRANT_EXPIRED' })
    expect(f.ports.retire).toHaveBeenCalledTimes(1)
    expect(f.ports.commit).not.toHaveBeenCalled()
    expect(f.ports.recordAttempt).not.toHaveBeenCalled()
    expect(f.ports.send).not.toHaveBeenCalled()
    if (prepared) {
      expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
        reason: 'ALREADY_CONSUMED'
      })
    }
  }
)

it('stops Enter at exact expiry after paste and quarantines unknown cleanup', async () => {
  const f = fixture(),
    prepared = await f.controller.prepare(f.scope)
  let writes = 0
  f.ports.send.mockImplementationOnce(async (_op, options) => {
    options.beforeWrite('a')
    writes++
    f.expire()
    options.beforeWrite('a')
    writes++
    return {} as never
  })
  f.ports.retire.mockImplementationOnce(() => {
    throw new Error('cleanup outcome unknown')
  })
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    state: 'QUARANTINED',
    reason: 'GRANT_EXPIRED',
    effects: expect.arrayContaining(['CLEANUP_OUTCOME_UNKNOWN'])
  })
  expect(writes).toBe(1)
  expect(f.ports.retire).toHaveBeenCalledTimes(1)
  expect(f.controller.canAuthorize()).toBe(false)
  expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
    reason: 'ALREADY_CONSUMED'
  })
})
