import { afterEach, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import { createSessionNativeStructuredOperation } from './session-native-structured-operation'
import type { SessionNativeCompletionEvent } from './session-native-attempt-completion'
import type { SessionNativeAttestationFailure } from './session-native-launch-contract'
const databases: OrchestrationDb[] = []
const controllers: { dispose(): void }[] = []
afterEach(() => {
  for (const c of controllers.splice(0)) {
    c.dispose()
  }
  for (const db of databases.splice(0)) {
    db.close()
  }
  vi.useRealTimers()
})
function fixture(now: () => number = () => 1, personal = false) {
  const db = new OrchestrationDb(':memory:')
  databases.push(db)
  const results = new SessionNativeAttemptResults(db)
  const proof = {
    projectId: 'p',
    workspaceId: 'w',
    grantId: 'g',
    ownershipEpoch: 'epoch',
    sessionId: 's',
    expiresAt: 60000,
    canonicalRoot: 'E:/qa'
  }
  let authorized = true,
    configured = true
  const document = {}
  let emit: ((event: SessionNativeCompletionEvent) => void) | undefined
  let identity: Parameters<
    NonNullable<Parameters<typeof createSessionNativeStructuredOperation>[0]['createTransport']>
  >[0]['identity']
  const close = vi.fn(async () => true)
  const start = vi.fn(async () => {})
  const verifyEnvironment = vi.fn(async () => true)
  const recordEvidence = vi.fn()
  const confirmPrompt = vi.fn(async () => true)
  const transport = vi.fn()
  const acceptsConnection = vi.fn(async () => true)
  const readAttestationFailure = vi.fn<() => SessionNativeAttestationFailure | null>(() => null)
  const c = createSessionNativeStructuredOperation({
    personal,
    confirmPrompt,
    db,
    results,
    source: { current: () => (authorized ? proof : null), subscribe: () => () => {} },
    document: { current: () => document },
    enabled: () => true,
    now,
    recordEvidence,
    readLaunch: () =>
      configured
        ? {
            launch: { command: 'pinned', args: [], cwd: proof.canonicalRoot },
            current: () => configured,
            verifyEnvironment,
            readChildEvidence: () => null,
            acceptsConnection,
            readAttestationFailure
          }
        : null,
    createTransport: (d) => {
      transport(d)
      identity = d.identity
      return {
        start,
        close,
        cleanupState: () => 'exited',
        bind: () => ({
          provider: 'codex',
          providerSessionId: 'thread',
          providerThreadId: 'thread',
          providerTurnId: 'turn',
          startedAt: 1,
          subscribe: (listener) => {
            emit = listener
            return () => {
              emit = undefined
            }
          }
        })
      }
    }
  })
  controllers.push(c)
  return {
    c,
    confirmPrompt,
    transport,
    results,
    db,
    start,
    close,
    verifyEnvironment,
    recordEvidence,
    acceptsConnection,
    readAttestationFailure,
    unconfigure: () => {
      configured = false
    },
    revoke: () => {
      authorized = false
    },
    complete: (terminalState: 'succeeded' | 'failed' = 'succeeded') =>
      emit?.({
        ...identity!,
        provider: 'codex',
        providerSessionId: 'thread',
        providerThreadId: 'thread',
        providerTurnId: 'turn',
        event: 'turn/completed',
        source: 'main-owned-provider',
        terminalState,
        result: 'OK',
        observedAt: 2
      })
  }
}
it.each([
  ['PROCESS_START_TIME_UNAVAILABLE', 'PROCESS_START_TIME_UNAVAILABLE'],
  ['raw secret /private/config', 'ATTESTATION_REASON_UNAVAILABLE'],
  [null, 'ATTESTATION_REASON_UNAVAILABLE']
])(
  'persists sanitized attestation denial before generic transport failure: %s',
  async (reason, expected) => {
    const f = fixture()
    f.acceptsConnection.mockResolvedValue(false)
    f.readAttestationFailure.mockReturnValue(reason as SessionNativeAttestationFailure | null)
    f.start.mockImplementation(async () => {
      const transport = f.transport.mock.calls[0][0]
      expect(await transport.acceptsConnection({})).toBe(false)
      expect(f.recordEvidence).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: 'child-attestation',
          decision: 'DENY',
          reason: expected
        })
      )
      throw new Error('STRUCTURED_CHILD_ATTESTATION_DENIED')
    })
    const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
    expect(await f.c.submit(ready.operationRef!)).toMatchObject({
      state: 'FAILED',
      reason: 'STRUCTURED_CHILD_ATTESTATION_DENIED'
    })
    expect(f.db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(
      0
    )
    expect(JSON.stringify(f.recordEvidence.mock.calls)).not.toContain('raw secret')
  }
)

it('retains negative attestation evidence when the launch retires during the check', async () => {
  const f = fixture()
  f.readAttestationFailure.mockReturnValue('LAUNCH_FACTS_CHANGED')
  f.acceptsConnection.mockImplementation(async () => {
    f.unconfigure()
    return false
  })
  f.start.mockImplementation(async () => {
    await f.transport.mock.calls[0][0].acceptsConnection({})
  })
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  expect(await f.c.submit(ready.operationRef!)).toMatchObject({ availability: 'NOT_PROVEN' })
  expect(f.recordEvidence).toHaveBeenCalledWith(
    expect.objectContaining({
      kind: 'child-attestation',
      decision: 'DENY',
      reason: 'LAUNCH_FACTS_CHANGED'
    })
  )
  expect(f.db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(0)
})

it('blocks missing verified launch without creating Run/Task or starting a child', async () => {
  const f = fixture()
  f.unconfigure()
  expect(await f.c.prepare({ projectId: 'p', workspaceId: 'w' })).toMatchObject({
    state: 'BLOCKED',
    reason: 'OFFLINE_LAUNCH_UNPROVEN'
  })
  expect(f.db.db.prepare('SELECT count(*) n FROM runs WHERE legacy = 0').get()?.n).toBe(0)
  expect(f.start).not.toHaveBeenCalled()
})

it('refuses an unverified engine before ledger creation or child spawn', async () => {
  const f = fixture()
  f.verifyEnvironment.mockResolvedValue(false)
  expect(await f.c.prepare({ projectId: 'p', workspaceId: 'w' })).toMatchObject({
    state: 'FAILED',
    reason: 'OFFLINE_ENGINE_UNPROVEN'
  })
  expect(f.db.db.prepare('SELECT count(*) n FROM runs WHERE legacy = 0').get()?.n).toBe(0)
  expect(f.start).not.toHaveBeenCalled()
})

it('rechecks the original authorization after the asynchronous engine preflight', async () => {
  const f = fixture()
  f.verifyEnvironment.mockImplementation(async () => {
    f.revoke()
    return true
  })
  expect(await f.c.prepare({ projectId: 'p', workspaceId: 'w' })).toMatchObject({
    state: 'REVOKED'
  })
  expect(f.start).not.toHaveBeenCalled()
})
it('sends once and binds immutable result and ledger settlement to the owned transport', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  expect(ready).toMatchObject({ state: 'PREPARED' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce())
  await Promise.resolve()
  f.complete()
  const result = await pending
  expect(result).toMatchObject({ availability: 'PROVEN', state: 'PROVEN' })
  if (result.availability !== 'PROVEN') {
    throw new Error('missing proof')
  }
  expect(
    f.results.read({ projectId: 'p', workspaceId: 'w', attemptId: result.attemptId })
  ).toMatchObject({
    availability: 'PROVEN',
    snapshot: { result: 'OK', requestId: result.requestId }
  })
  expect(f.db.getTask(result.taskId)?.status).toBe('completed')
  await f.c.submit(ready.operationRef!)
  expect(f.start).toHaveBeenCalledOnce()
})
it('revocation closes the owned transport and discards a late completion', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce())
  f.revoke()
  f.c.revoke()
  f.complete()
  expect(await pending).toMatchObject({ availability: 'NOT_PROVEN', state: 'REVOKED' })
  expect(f.db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(0)
  expect(f.close).toHaveBeenCalled()
})

it('consumes Submit before engine revalidation and does not refund after denial', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  f.verifyEnvironment.mockResolvedValue(false)
  expect(await f.c.submit(ready.operationRef!)).toMatchObject({
    state: 'FAILED',
    reason: 'OFFLINE_ENGINE_UNPROVEN'
  })
  f.verifyEnvironment.mockResolvedValue(true)
  await f.c.submit(ready.operationRef!)
  expect(f.start).not.toHaveBeenCalled()
})

it('preserves provider failure as a failed immutable result and terminal ledger', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce())
  await Promise.resolve()
  f.complete('failed')
  const result = await pending
  if (result.availability !== 'PROVEN') {
    throw new Error('missing failed completion')
  }
  expect(f.db.getTask(result.taskId)?.status).toBe('failed')
  expect(
    f.results.read({ projectId: 'p', workspaceId: 'w', attemptId: result.attemptId })
  ).toMatchObject({ snapshot: { terminalState: 'failed' } })
})

it('quarantines unproven root exit while preserving an already committed snapshot', async () => {
  const f = fixture()
  f.close.mockResolvedValue(false)
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce())
  await Promise.resolve()
  f.complete()
  expect(await pending).toMatchObject({ state: 'QUARANTINED', reason: 'CHILD_EXIT_UNVERIFIABLE' })
  expect(f.db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(1)
  expect(f.c.canAuthorize()).toBe(false)
})

it('fails closed before sending if preserving attempt evidence fails', async () => {
  const f = fixture()
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  f.recordEvidence.mockImplementation(() => {
    throw new Error('disk full')
  })
  expect(await f.c.submit(ready.operationRef!)).toMatchObject({
    state: 'QUARANTINED',
    reason: 'EVIDENCE_WRITE_FAILED'
  })
  expect(f.start).not.toHaveBeenCalled()
  expect(f.c.canAuthorize()).toBe(false)
})

it('preserves the exact grant scope in evidence before any attempt exists', async () => {
  const f = fixture()
  f.verifyEnvironment.mockResolvedValue(false)
  await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  expect(f.recordEvidence).toHaveBeenCalledWith(
    expect.objectContaining({
      scope: {
        projectId: 'p',
        workspaceId: 'w',
        authorizationEpoch: 'epoch',
        authorizationSessionId: 's',
        grantId: 'g',
        expiresAt: 60000
      }
    })
  )
})

it('accepts a real completion after ten seconds while the original grant remains current', async () => {
  vi.useFakeTimers()
  let time = 1
  const f = fixture(() => time)
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.advanceTimersByTimeAsync(0)
  expect(f.c.read('p')).toMatchObject({ state: 'OBSERVING' })
  time = 11001
  await vi.advanceTimersByTimeAsync(11000)
  expect(f.c.read('p')).toMatchObject({ state: 'OBSERVING' })
  expect(f.close).not.toHaveBeenCalled()
  f.complete()
  const completed = await pending
  expect(completed).toMatchObject({ availability: 'PROVEN', state: 'PROVEN' })
  if (completed.availability !== 'PROVEN') {
    throw new Error('missing delayed completion')
  }
  expect(
    f.results.read({ projectId: 'p', workspaceId: 'w', attemptId: completed.attemptId })
  ).toMatchObject({ availability: 'PROVEN', snapshot: { result: 'OK' } })
  expect(f.close).toHaveBeenCalledOnce()
  expect(f.start).toHaveBeenCalledOnce()
})

it('keeps the original expiry during a late Submit and rejects completion at that boundary', async () => {
  vi.useFakeTimers()
  let time = 45000
  const f = fixture(() => time)
  const ready = await f.c.prepare({ projectId: 'p', workspaceId: 'w' })
  const pending = f.c.submit(ready.operationRef!)
  await vi.advanceTimersByTimeAsync(0)
  time = 59999
  await vi.advanceTimersByTimeAsync(14999)
  expect(f.c.read('p')).toMatchObject({ state: 'OBSERVING' })
  time = 60000
  f.complete()
  await vi.advanceTimersByTimeAsync(1)
  expect(await pending).toMatchObject({ availability: 'NOT_PROVEN', state: 'EXPIRED' })
  f.complete()
  expect(f.db.db.prepare('SELECT count(*) n FROM session_native_attempt_results').get()?.n).toBe(0)
  expect(f.close).toHaveBeenCalled()
  await f.c.submit(ready.operationRef!)
  expect(f.start).toHaveBeenCalledOnce()
})

it('confirms and freezes the Personal prompt for ledger, transport and persisted result', async () => {
  const f = fixture(undefined, true)
  const scope = { projectId: 'p', workspaceId: 'w', prompt: 'Explain this project' }
  f.confirmPrompt.mockImplementation(async () => {
    scope.prompt = 'changed after confirmation'
    return true
  })
  const ready = await f.c.prepare(scope)
  expect(ready).toMatchObject({ state: 'PREPARED', prompt: 'Explain this project' })
  expect(f.confirmPrompt).toHaveBeenCalledWith(
    expect.objectContaining({ prompt: 'Explain this project' })
  )
  const pending = f.c.submit(ready.operationRef!)
  await vi.waitFor(() => expect(f.start).toHaveBeenCalledOnce())
  await Promise.resolve()
  expect(f.transport).toHaveBeenCalledWith(
    expect.objectContaining({ personal: true, prompt: 'Explain this project' })
  )
  f.complete()
  const completed = await pending
  if (completed.availability !== 'PROVEN') {
    throw new Error('missing result')
  }
  expect(f.db.getTask(completed.taskId)?.spec).toBe('Explain this project')
})

it.each(['', '   ', 'x'.repeat(8001)])(
  'rejects invalid Personal prompts before confirmation or launch',
  async (prompt) => {
    const f = fixture(undefined, true)
    expect(await f.c.prepare({ projectId: 'p', workspaceId: 'w', prompt })).toMatchObject({
      state: 'BLOCKED',
      reason: 'INVALID_PROMPT'
    })
    expect(f.confirmPrompt).not.toHaveBeenCalled()
    expect(f.verifyEnvironment).not.toHaveBeenCalled()
  }
)

it('retires a grant revoked during prompt confirmation before creating records', async () => {
  const f = fixture(undefined, true)
  f.confirmPrompt.mockImplementation(async () => {
    f.revoke()
    return true
  })
  expect(
    await f.c.prepare({ projectId: 'p', workspaceId: 'w', prompt: 'Read project' })
  ).toMatchObject({ state: 'REVOKED' })
  expect(f.db.db.prepare('SELECT count(*) n FROM runs WHERE legacy = 0').get()?.n).toBe(0)
  expect(f.start).not.toHaveBeenCalled()
})
