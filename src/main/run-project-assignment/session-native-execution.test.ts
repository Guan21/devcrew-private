import { recordSessionNativeSpawnOrigin } from './session-native-spawn-origin'
import { recordSessionNativeTurnEvidence } from './session-native-turn-evidence'
import { afterEach, describe, expect, it, vi } from 'vitest'

const disposers: (() => void)[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
})
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { attachSessionNativeExecution } from './session-native-execution'
import type { SessionNativeCompletionEvent } from './session-native-attempt-completion'
import type { SessionNativeAttemptIdentity } from '../../shared/session-native-attempt-result'

function fixture(
  initialOrigin = true,
  reservationOnly = false,
  completion: Pick<
    Parameters<typeof attachSessionNativeExecution>[1],
    'results' | 'completionSource'
  > = {}
) {
  let proof = {
    projectId: 'p',
    workspaceId: 'w',
    grantId: 'g',
    ownershipEpoch: 'e',
    sessionId: 's',
    canonicalRoot: 'E:\\root',
    expiresAt: 1000
  }
  let invalidate = () => {}
  const run = {
    id: 'r',
    legacy: 0,
    home_database: 'this_database',
    coordinator_handle: 'shell',
    coordinator_pane_key: 'shell-pane',
    consumer_generation: 1
  }
  const dispatch = {
    id: 'd',
    run_id: 'r',
    task_id: 't',
    assignee_handle: 'worker',
    assignee_pane_key: 'worker-pane',
    process_incarnation: 'worker:i',
    launch_token_hash: 'hash',
    consumer_generation: 1,
    capability_revoked_at: null
  }
  const authority = (handle: string) => ({
    runtimeId: 'rt',
    terminalHandle: handle,
    ptyId: handle,
    paneKey: `${handle}-pane`,
    worktreeId: 'w',
    processIncarnation: handle === 'worker' ? 'worker:i' : 'shell:shell-i',
    launchTokenHash: 'hash',
    hostScope: { kind: 'local', hostId: 'local' }
  })
  const ptys = new Map(
    ['shell', 'worker'].map((handle) => [
      handle,
      {
        ptyId: handle,
        worktreeId: 'w',
        paneKey: `${handle}-pane`,
        connected: true,
        connectionId: null,
        isWsl: false,
        wslDistro: null,
        incarnationId: handle === 'worker' ? 'i' : 'shell-i',
        launchIncarnationId: 'i',
        launchAgent: handle === 'worker' ? 'codex' : null,
        launchToken: 'secret'
      }
    ])
  )
  const runtime = {
    runtimeId: 'rt',
    ptysById: ptys,
    getWorkspaceSessionHostIdForWorktree: () => 'local',
    getOrchestrationDispatchAuthority: authority,
    getPtyLivenessVerdict: () => ({ status: 'live' }),
    getTerminalPromptRequestBinding: () => ({
      ptyId: 'worker',
      processIncarnation: 'i',
      generation: 1
    }),
    getOrchestrationDb: () => ({
      getRun: () => run,
      getDispatchContextById: () => dispatch,
      getDispatchContext: () => dispatch
    })
  } as unknown as OrcaRuntimeService
  const registry = attachSessionNativeExecution(runtime, {
    ...completion,
    reservationOnly,
    source: {
      current: () => proof,
      subscribe: (listener) => {
        invalidate = listener
        return () => {}
      }
    },
    now: () => 10
  })
  disposers.push(() => registry.dispose())
  const origin = (cwd = 'E:\\root') =>
    recordSessionNativeSpawnOrigin({
      ptyId: 'worker',
      incarnationId: 'i',
      workspaceId: 'w',
      cwd,
      pid: 123,
      nativeWindows: true
    })
  if (initialOrigin) {
    origin()
  }
  const prompt = recordSessionNativeTurnEvidence(
    {
      requestId: 'q',
      stages: ['turn_started'] as ['turn_started'],
      provider: 'codex' as const,
      observation: 'supported' as const,
      processIncarnation: 'i',
      generation: 1,
      baselineWorkingSequence: 0
    },
    'hook'
  )
  const capture = () => registry.captureRunCreation('shell')?.complete('r')
  const attempt = () =>
    registry.captureAttempt({
      runId: 'r',
      taskId: 't',
      dispatchId: 'd',
      terminalHandle: 'worker',
      created: true,
      structured: false,
      requestId: 'q'
    })
  const prove = () => {
    capture()
    attempt()
    registry.observeTurn('d', prompt)
  }
  return {
    registry,
    proof: () => proof,
    origin,
    prompt,
    prove,
    capture,
    attempt,
    run,
    dispatch,
    ptys,
    invalidate: () => invalidate(),
    changeProof: () => {
      proof = { ...proof, sessionId: 'new' }
    }
  }
}

describe('session native execution', () => {
  it('captures completion authority from the same native proof/request/incarnation and retires it on revoke', () => {
    let receive: (event: SessionNativeCompletionEvent) => void = () => {}
    let identity: SessionNativeAttemptIdentity | undefined
    const write = vi.fn()
    const turn = {
      provider: 'codex' as const,
      providerSessionId: 'provider-session',
      providerThreadId: 'thread',
      providerTurnId: 'turn'
    }
    const bind = vi.fn((captured: SessionNativeAttemptIdentity) => {
      identity = captured
      return {
        ...turn,
        startedAt: 1,
        subscribe: (listener: typeof receive) => {
          receive = listener
          return () => {}
        }
      }
    })
    const f = fixture(true, false, { results: { write } as never, completionSource: { bind } })
    f.prove()
    expect(identity).toMatchObject({
      projectId: 'p',
      workspaceId: 'w',
      runId: 'r',
      taskId: 't',
      attemptId: 'd',
      authorizationEpoch: 'e',
      authorizationSessionId: 's',
      grantId: 'g',
      requestId: 'q',
      agentInstanceId: 'worker:i',
      generation: 1
    })
    const event = {
      ...identity!,
      ...turn,
      event: 'turn/completed' as const,
      source: 'main-owned-provider' as const,
      terminalState: 'succeeded' as const,
      observedAt: 2,
      result: 'marker'
    }
    receive(event)
    expect(write).toHaveBeenCalledOnce()
    f.invalidate()
    receive(event)
    expect(write).toHaveBeenCalledOnce()
  })
  it('requires strict hook evidence only for a captured native attempt and its request', () => {
    const f = fixture()
    expect(f.registry.requiresHookEvidence('worker', 'q')).toBe(false)
    f.capture()
    f.attempt()
    expect(f.registry.requiresHookEvidence('worker')).toBe(true)
    expect(f.registry.requiresHookEvidence('worker', 'q')).toBe(true)
    expect(f.registry.requiresHookEvidence('worker', 'ordinary-request')).toBe(false)
    expect(f.registry.requiresHookEvidence('ordinary-terminal', 'q')).toBe(false)
    f.invalidate()
    expect(f.registry.requiresHookEvidence('worker', 'q')).toBe(false)
  })
  it('denies ordinary Run and same-root hook proof before any private reservation in v2 mode', () => {
    const f = fixture(true, true)
    f.prove()
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
    expect(f.registry.captureRunCreation('shell')).toBeNull()
  })
  it('requires an operation-owned attempt predicate in v2 mode', () => {
    const f = fixture(false, true)
    const ticket = f.registry.reserveRunCreation(f.proof(), () => true)
    ticket.capture('shell')!.complete('r')
    ticket.recordOrigin('worker:i')
    f.attempt()
    f.registry.observeTurn('d', f.prompt)
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
  })
  it('rejects a foreign request without consuming the exact v2 attempt', () => {
    const f = fixture(false, true)
    const exact = {
      runId: 'r',
      taskId: 't',
      dispatchId: 'd',
      terminalHandle: 'worker',
      created: true,
      structured: false,
      requestId: 'q'
    }
    const ticket = f.registry.reserveRunCreation(
      f.proof(),
      () => true,
      (input) =>
        Object.entries(exact).every(([key, value]) => input[key as keyof typeof input] === value)
    )
    ticket.capture('shell')!.complete('r')
    ticket.recordOrigin('worker:i')
    f.registry.captureAttempt({ ...exact, requestId: 'foreign' })
    f.attempt()
    f.registry.observeTurn('d', f.prompt)
    expect(f.registry.read('p')).toMatchObject({ availability: 'PROVEN', requestId: 'q' })
  })
  it('requires one exact Main Run, fresh Codex launch, attempt and observed prompt turn', () => {
    const f = fixture()
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
    f.capture()
    f.attempt()
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
    f.registry.observeTurn('d', f.prompt)
    expect(f.registry.read('p')).toMatchObject({
      availability: 'PROVEN',
      projectId: 'p',
      runId: 'r',
      taskId: 't',
      attemptId: 'd',
      agent: 'codex',
      agentInstanceId: 'worker:i',
      requestId: 'q'
    })
  })
  it.each(['request', 'incarnation', 'generation', 'unsupported'] as const)(
    'rejects mismatched %s observation',
    (kind) => {
      const f = fixture()
      f.capture()
      f.attempt()
      const prompt = {
        ...f.prompt,
        ...(kind === 'request'
          ? { requestId: 'wrong' }
          : kind === 'incarnation'
            ? { processIncarnation: 'old' }
            : kind === 'generation'
              ? { generation: 2 }
              : { observation: 'unsupported' as const })
      }
      f.registry.observeTurn('d', prompt)
      expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
    }
  )
  it.each(['project', 'revoke', 'session', 'run', 'attempt', 'process'] as const)(
    'fences %s replacement and cannot restore evidence with a late report',
    (kind) => {
      const f = fixture()
      f.prove()
      if (kind === 'revoke') {
        f.invalidate()
      }
      if (kind === 'session') {
        f.changeProof()
      }
      if (kind === 'run') {
        f.run.consumer_generation++
      }
      if (kind === 'attempt') {
        f.dispatch.consumer_generation++
      }
      if (kind === 'process') {
        f.ptys.get('worker')!.incarnationId = 'replacement'
      }
      expect(f.registry.read(kind === 'project' ? 'other' : 'p')).toEqual({
        availability: 'NOT_PROVEN'
      })
      f.registry.observeTurn('d', f.prompt)
      expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
    }
  )
  it.each(['missing', 'fallback'] as const)('rejects %s actual spawn origin', (kind) => {
    const f = fixture(false)
    if (kind === 'fallback') {
      f.origin('C:\\fallback')
    }
    f.prove()
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
  })
  it('rejects generic lifecycle turn receipts', () => {
    const f = fixture()
    f.capture()
    f.attempt()
    f.registry.observeTurn('d', { ...f.prompt })
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
  })
  it('invalidates observed proof on local attempt revocation without a read', async () => {
    vi.useFakeTimers()
    const f = fixture()
    f.prove()
    const invalidated = vi.fn()
    f.registry.subscribe(invalidated)
    f.dispatch.consumer_generation++
    await vi.advanceTimersByTimeAsync(100)
    expect(invalidated).toHaveBeenCalledTimes(1)
  })
  it('does not reuse a consumed grant after revocation', () => {
    const f = fixture()
    f.prove()
    f.invalidate()
    f.prove()
    expect(f.registry.read('p')).toEqual({ availability: 'NOT_PROVEN' })
  })
})
