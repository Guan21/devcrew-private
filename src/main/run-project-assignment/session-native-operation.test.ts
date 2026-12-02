import { afterEach, expect, it, vi } from 'vitest'
import { attachSessionNativeOperation } from './session-native-operation'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'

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
    preflight: vi.fn(() => true),
    reserve: vi.fn(() => capture),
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
  const allowSubmit = vi.fn(() => true)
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
  f.ports.preflight.mockReturnValue(false)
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
  f.ports.preflight.mockReturnValue(false)
  f.evidence.mockImplementation(() => {
    throw new Error('evidence unavailable')
  })
  expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'QUARANTINED' })
  expect(f.ports.create).not.toHaveBeenCalled()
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
  expect(f.ports.preflight).not.toHaveBeenCalled()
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
