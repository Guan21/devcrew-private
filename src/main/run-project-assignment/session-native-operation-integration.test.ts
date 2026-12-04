import { afterEach, describe, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../shared/stable-pane-id'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { captureNativeBackgroundLaunch } from './native-run-background-launch'
import { attachSessionNativeExecution } from './session-native-execution'
import { attachSessionNativeOperation } from './session-native-operation'
import {
  SESSION_NATIVE_PROMPT,
  type SessionNativeOperation
} from './session-native-operation-contracts'
import {
  createSessionNativeOperationPorts,
  type SessionNativeVerifiedLaunch
} from './session-native-operation-runtime'
import { recordSessionNativeSpawnOrigin } from './session-native-spawn-origin'
import { recordSessionNativeTurnEvidence } from './session-native-turn-evidence'
import type { RuntimeTerminalPromptDelivery } from '../../shared/runtime-terminal-contracts'

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0).toReversed()) {
    dispose()
  }
  vi.restoreAllMocks()
})

// Main-only injected launch/provider fixture: this is cross-layer regression evidence, not native proof.
function fixture(verified = true) {
  const db = new OrchestrationDb(':memory:')
  disposers.push(() => db.close())
  let grant = 1,
    serial = 0
  let launchCurrent = true,
    submitAllowed = true
  let proof = nextProof()
  function nextProof() {
    return {
      projectId: 'p',
      workspaceId: 'w',
      canonicalRoot: 'E:/fixture-root',
      grantId: `g-${grant}`,
      ownershipEpoch: `e-${grant}`,
      sessionId: 's',
      expiresAt: performance.now() + 60_000
    }
  }
  const sourceListeners = new Set<() => void>()
  const source = {
    current: (workspaceId: string) => (workspaceId === proof.workspaceId ? proof : null),
    subscribe: (fn: () => void) => {
      sourceListeners.add(fn)
      return () => {
        sourceListeners.delete(fn)
      }
    }
  }
  const ptys = new Map<string, Record<string, unknown>>()
  const authorities = new Map<string, Record<string, unknown>>()
  const callbacks: { complete(): void; discard(): void }[] = []
  const writes: string[] = []
  const exited = new Set<string>()
  let sendPause: (() => Promise<void>) | undefined
  let afterPaste: (() => void) | undefined
  const runtime = {
    runtimeId: 'fixture-runtime',
    ptysById: ptys,
    createPreAllocatedTerminalHandle: () => `term_fixture_${++serial}`,
    getOrchestrationDb: () => db,
    getOrchestrationDispatchAuthority: (handle: string) => authorities.get(handle),
    getWorkspaceSessionHostIdForWorktree: () => 'local',
    getPtyLivenessVerdict: (ptyId: string) => ({ status: exited.has(ptyId) ? 'exited' : 'live' }),
    ptyController: {
      kill: vi.fn((ptyId: string) => {
        exited.add(ptyId)
      })
    },
    getNestedWorkerMaxDepth: () => 3,
    cancelMessageWaiters: vi.fn(),
    getTerminalPromptRequestBinding: () => ({ generation: 1, processIncarnation: 'i' }),
    waitForTerminal: vi.fn(async (handle: string) => ({
      satisfied: true,
      condition: 'tui-idle',
      handle
    })),
    observeTerminalAgentPrompt: vi.fn(
      async (_handle: string, prompt: RuntimeTerminalPromptDelivery) => prompt
    ),
    createTerminal: vi.fn(
      async (
        workspaceId: string,
        options: {
          preAllocatedHandle: string
          tabId: string
          leafId: string
          launchAgent?: string
          onPtySpawnCommitted(): void
          [key: string]: unknown
        }
      ) => {
        const handle = options.preAllocatedHandle,
          paneKey = makePaneKey(options.tabId, options.leafId)
        const ptyId = `pty_${handle}`,
          incarnationId = 'i',
          pid = serial + 100
        const captured = captureNativeBackgroundLaunch(
          runtime as unknown as OrcaRuntimeService,
          { id: workspaceId, connectionId: null },
          proof.canonicalRoot,
          { handle, paneKey }
        )!
        const result = { id: ptyId, incarnationId, pid, isReattach: false } as never
        callbacks.push({
          complete: () => captured.complete(result, handle, false),
          discard: () => captured.discard()
        })
        captured.assertBeforeSpawn(
          options.launchAgent
            ? {
                launchAgent: options.launchAgent,
                command: 'codex',
                env: { CODEX_HOME: 'E:/injected-test-home' }
              }
            : {}
        )
        options.onPtySpawnCommitted()
        recordSessionNativeSpawnOrigin({
          ptyId,
          incarnationId,
          pid,
          nativeWindows: true,
          workspaceId,
          cwd: proof.canonicalRoot
        })
        ptys.set(ptyId, {
          ptyId,
          worktreeId: workspaceId,
          paneKey,
          connected: true,
          connectionId: null,
          isWsl: false,
          wslDistro: null,
          incarnationId,
          launchAgent: options.launchAgent ?? null,
          launchToken: options.launchAgent ? 'injected-secret' : null,
          launchIncarnationId: incarnationId
        })
        authorities.set(handle, {
          runtimeId: runtime.runtimeId,
          terminalHandle: handle,
          ptyId,
          paneKey,
          worktreeId: workspaceId,
          processIncarnation: `${ptyId}:${incarnationId}`,
          launchTokenHash: options.launchAgent ? 'injected-launch-hash' : null,
          hostScope: { kind: 'local', hostId: 'local' }
        })
        captured.complete(result, handle, false)
        captured.discard()
        return { handle, ptyId }
      }
    ),
    sendTerminalAgentPrompt: vi.fn(
      async (
        handle: string,
        text: string,
        options: {
          beforeWrite(id: string): void
          afterWrite?(): void
          onInputAccepted?(value: unknown): void
          requestId: string
        }
      ) => {
        await sendPause?.()
        const pty = String(authorities.get(handle)!.ptyId)
        options.beforeWrite(pty)
        writes.push(text)
        options.afterWrite?.()
        afterPaste?.()
        options.beforeWrite(pty)
        writes.push('ENTER')
        options.afterWrite?.()
        const response: { prompt: RuntimeTerminalPromptDelivery } = {
          prompt: {
            requestId: options.requestId,
            provider: 'codex',
            observation: 'supported',
            processIncarnation: 'i',
            generation: 1,
            baselineWorkingSequence: 0,
            stages: ['input_accepted']
          }
        }
        options.onInputAccepted?.(response)
        return response
      }
    )
  }
  const typedRuntime = runtime as unknown as OrcaRuntimeService
  const registry = attachSessionNativeExecution(typedRuntime, { source, reservationOnly: true })
  disposers.push(registry.dispose)
  const verifiedChildren = new WeakSet<SessionNativeOperation>()
  const launch = {
    mayStart: vi.fn((op: SessionNativeOperation) => launchCurrent && op.proof === proof),
    waitForChild: vi.fn(async (op: SessionNativeOperation) => {
      verifiedChildren.add(op)
    }),
    childCurrent: vi.fn(
      (op: SessionNativeOperation) =>
        launchCurrent && op.proof === proof && verifiedChildren.has(op)
    ),
    optionsFor: vi.fn((_op: SessionNativeOperation) => ({ launchAgent: 'codex' as const })),
    acceptsFinalLaunch: vi.fn(
      (op, input) =>
        op.proof === proof &&
        input.command === 'codex' &&
        input.env?.CODEX_HOME === 'E:/injected-test-home'
    )
  } satisfies SessionNativeVerifiedLaunch
  const evidence = vi.fn((_op: SessionNativeOperation) => {})
  const ports = createSessionNativeOperationPorts(typedRuntime, verified ? launch : undefined)
  const controller = attachSessionNativeOperation(typedRuntime, {
    source,
    document: { current: () => source },
    enabled: () => true,
    allowSubmit: () => submitAllowed,
    recordEvidence: evidence,
    ports
  })
  disposers.push(controller.dispose)
  const rows = (table: string) =>
    db.db
      .prepare(
        `SELECT * FROM ${table}${table === 'runs' ? ' WHERE legacy = 0' : ''} ORDER BY rowid`
      )
      .all()
  return {
    db,
    runtime,
    launch,
    evidence,
    controller,
    writes,
    callbacks,
    rows,
    scope: { projectId: 'p', workspaceId: 'w' },
    pauseSend: (pause: () => Promise<void>) => {
      sendPause = pause
    },
    afterPaste: (fn: () => void) => {
      afterPaste = fn
    },
    freshGrant: () => {
      grant++
      proof = nextProof()
    },
    withdrawSubmit: () => {
      submitAllowed = false
    },
    withdrawLaunch: () => {
      launchCurrent = false
    },
    replaceSession: () => {
      proof = { ...proof, sessionId: 'successor-session' }
    }
  }
}

describe('injected Main operation integration (not native acceptance)', () => {
  it('retires the exact Task and terminals after final prepare evidence fails', async () => {
    const f = fixture()
    f.evidence.mockImplementation(() => {
      throw new Error('evidence disk unavailable')
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({
      state: 'QUARANTINED',
      reason: 'EVIDENCE_WRITE_FAILED'
    })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
    expect(f.controller.canAuthorize()).toBe(false)
    expect(f.writes).toEqual([])
    f.controller.revoke()
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
    expect(f.controller.read('p')).toMatchObject({ state: 'QUARANTINED' })
  })

  it('retires the exact dispatch after final submit evidence fails', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    f.evidence.mockImplementation(() => {
      throw new Error('evidence disk unavailable')
    })
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      state: 'QUARANTINED',
      reason: 'EVIDENCE_WRITE_FAILED'
    })
    expect(f.writes).toEqual([SESSION_NATIVE_PROMPT, 'ENTER'])
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.rows('dispatch_contexts')).toEqual([
      expect.objectContaining({ status: 'failed', capability_revoked_at: expect.any(String) })
    ])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
    expect(f.controller.canAuthorize()).toBe(false)
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      reason: 'ALREADY_CONSUMED'
    })
  })

  it('passes the exact operation through start, launch options, final launch and child receipt', async () => {
    const f = fixture()
    expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'PREPARED' })
    const op = f.launch.waitForChild.mock.calls[0]![0]
    expect(f.launch.optionsFor).toHaveBeenCalledWith(op)
    expect(f.launch.acceptsFinalLaunch).toHaveBeenCalledWith(
      op,
      expect.objectContaining({ command: 'codex' })
    )
    expect(f.launch.mayStart.mock.calls.every(([candidate]) => candidate === op)).toBe(true)
    expect(f.launch.childCurrent.mock.calls.every(([candidate]) => candidate === op)).toBe(true)
    expect(op.environmentVerified).toBe(true)
    expect(op.proof.expiresAt).toBeGreaterThan(performance.now())
  })

  it('refuses a child receipt for a different operation and retires both captured resources', async () => {
    const f = fixture()
    const accept = f.launch.waitForChild.getMockImplementation()!
    f.launch.waitForChild.mockImplementationOnce(async (op) => {
      await accept({ ...op })
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({
      state: 'FAILED',
      reason: 'ISOLATED_CHILD_VERIFICATION_UNPROVEN'
    })
    expect(f.rows('runs')).toEqual([])
    expect(f.rows('tasks')).toEqual([])
    expect(f.writes).toEqual([])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
  })

  it('does not reuse a previous operation child receipt after a fresh grant', async () => {
    const f = fixture()
    expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'PREPARED' })
    f.controller.revoke()
    f.freshGrant()
    f.launch.waitForChild.mockImplementationOnce(async () => {})
    expect(await f.controller.prepare(f.scope)).toMatchObject({
      state: 'FAILED',
      reason: 'ISOLATED_CHILD_VERIFICATION_UNPROVEN'
    })
    expect(f.rows('runs')).toHaveLength(1)
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.writes).toEqual([])
  })

  it.each([
    { projectId: 'foreign-project', workspaceId: 'w' },
    { projectId: 'p', workspaceId: 'foreign-workspace' }
  ])('rejects a foreign scope before process or record creation: %j', async (scope) => {
    const f = fixture()
    expect(await f.controller.prepare(scope)).toMatchObject({ reason: 'AUTHORIZATION_REQUIRED' })
    expect(f.runtime.createTerminal).not.toHaveBeenCalled()
    expect(f.rows('runs')).toEqual([])
    expect(f.rows('tasks')).toEqual([])
    expect(f.writes).toEqual([])
  })

  it('rejects a prepared operation after the source session is replaced', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    f.replaceSession()
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({ state: 'REVOKED' })
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(f.runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
  })

  it('retires prepared records when verified launch is withdrawn during readiness', async () => {
    const f = fixture()
    f.runtime.waitForTerminal.mockImplementationOnce(async (handle) => {
      f.withdrawLaunch()
      return { satisfied: true, condition: 'tui-idle', handle }
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'REVOKED' })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(f.writes).toEqual([])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
  })

  it('refuses dispatch commit when Submit permission is withdrawn during readiness', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    f.runtime.waitForTerminal.mockImplementationOnce(async (handle) => {
      f.withdrawSubmit()
      return { satisfied: true, condition: 'tui-idle', handle }
    })
    const result = await f.controller.submit(prepared.operationRef!)
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(f.runtime.sendTerminalAgentPrompt).not.toHaveBeenCalled()
    expect(result).toMatchObject({ state: 'FAILED', reason: 'REAL_TURN_NOT_AUTHORIZED' })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      reason: 'ALREADY_CONSUMED'
    })
  })

  it('retains partial paste facts when Submit permission is withdrawn before Enter', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    f.afterPaste(f.withdrawSubmit)
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      state: 'FAILED',
      reason: 'REAL_TURN_NOT_AUTHORIZED',
      effects: expect.arrayContaining(['PASTE_WRITTEN'])
    })
    expect(f.writes).toEqual([SESSION_NATIVE_PROMPT])
    expect(f.rows('dispatch_contexts')).toEqual([
      expect.objectContaining({ status: 'failed', capability_revoked_at: expect.any(String) })
    ])
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      reason: 'ALREADY_CONSUMED'
    })
  })

  it('publishes only the exact submitted hook turn and revokes its current proof', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    f.runtime.observeTerminalAgentPrompt.mockImplementationOnce(async (_handle, prompt) =>
      recordSessionNativeTurnEvidence(
        { ...prompt, stages: ['input_accepted', 'turn_started'] },
        'hook'
      )
    )
    const result = await f.controller.submit(prepared.operationRef!)
    expect(result).toMatchObject({
      availability: 'PROVEN',
      state: 'PROVEN',
      operationRef: prepared.operationRef
    })
    f.controller.revoke()
    expect(f.controller.read('p')).toMatchObject({ availability: 'NOT_PROVEN', state: 'REVOKED' })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
  })
  it('quarantines a lost create response even without a spawn-commit callback', async () => {
    const f = fixture()
    f.runtime.createTerminal.mockImplementationOnce(async () => {
      throw new Error('lost creation response')
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'QUARANTINED' })
    expect(f.controller.canAuthorize()).toBe(false)
    expect(f.writes).toEqual([])
    expect(f.runtime.createTerminal).toHaveBeenCalledTimes(1)
  })
  it('retires the bound coordinator while quarantining an unknown agent spawn', async () => {
    const f = fixture()
    const create = f.runtime.createTerminal.getMockImplementation()!
    f.runtime.createTerminal
      .mockImplementationOnce(create)
      .mockRejectedValueOnce(new Error('lost agent creation response'))
    expect(await f.controller.prepare(f.scope)).toMatchObject({ state: 'QUARANTINED' })
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(1)
    expect(f.rows('tasks')).toEqual([])
    expect(f.writes).toEqual([])
    expect(f.controller.canAuthorize()).toBe(false)
  })
  it('prepares a captured Run/Task without dispatch or input, then consumes submit once with the exact fixed prompt', async () => {
    const f = fixture(),
      prepared = await f.controller.prepare(f.scope)
    expect(prepared).toMatchObject({ state: 'PREPARED' })
    expect(f.runtime.createTerminal).toHaveBeenCalledTimes(2)
    expect(f.rows('runs')).toHaveLength(1)
    expect(f.rows('tasks')).toEqual([
      expect.objectContaining({ status: 'ready', spec: SESSION_NATIVE_PROMPT })
    ])
    expect(f.rows('dispatch_contexts')).toHaveLength(0)
    expect(f.writes).toEqual([])
    const first = f.controller.submit(prepared.operationRef!)
    expect(await f.controller.submit(prepared.operationRef!)).toMatchObject({
      reason: 'ALREADY_CONSUMED'
    })
    expect(await first).toMatchObject({ state: 'OBSERVING', availability: 'NOT_PROVEN' })
    expect(f.writes).toEqual([SESSION_NATIVE_PROMPT, 'ENTER'])
    expect(f.rows('dispatch_contexts')).toEqual([
      expect.objectContaining({ status: 'dispatched', capability_hash: expect.any(String) })
    ])
    expect(f.rows('worker_dispatches')).toEqual([])
    expect(f.runtime.sendTerminalAgentPrompt).toHaveBeenCalledTimes(1)
  })

  it.each(['before-paste', 'between-paste-enter'])(
    'revokes %s at the actual write boundaries',
    async (boundary) => {
      const f = fixture(),
        prepared = await f.controller.prepare(f.scope)
      let release!: () => void
      if (boundary === 'before-paste') {
        f.pauseSend(
          () =>
            new Promise<void>((resolve) => {
              release = resolve
            })
        )
      } else {
        f.afterPaste(() => f.controller.revoke())
      }
      const pending = f.controller.submit(prepared.operationRef!)
      if (boundary === 'before-paste') {
        await vi.waitFor(() => expect(release).toBeTypeOf('function'))
        f.controller.revoke()
        release()
      }
      const result = await pending
      expect(result).toMatchObject({ state: 'REVOKED' })
      expect(f.writes).toEqual(boundary === 'before-paste' ? [] : [SESSION_NATIVE_PROMPT])
      if (result.availability === 'NOT_PROVEN') {
        expect(result.effects?.includes('PASTE_WRITTEN')).toBe(boundary === 'between-paste-enter')
        expect(result.effects).not.toContain('ENTER_WRITTEN')
        expect(result.effects).not.toContain('INPUT_ACCEPTED')
      }
      expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
      expect(f.rows('dispatch_contexts')).toEqual([
        expect.objectContaining({ status: 'failed', capability_revoked_at: expect.any(String) })
      ])
    }
  )

  it('allows pending prepare revoke and retires only its partial records after readiness returns', async () => {
    const f = fixture()
    let release!: () => void
    f.runtime.waitForTerminal.mockImplementationOnce(
      (handle) =>
        new Promise((resolve) => {
          release = () => resolve({ satisfied: true, condition: 'tui-idle', handle })
        })
    )
    const pending = f.controller.prepare(f.scope)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    f.controller.revoke()
    expect(f.controller.canAuthorize()).toBe(false)
    release()
    expect(await pending).toMatchObject({ state: 'REVOKED' })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(f.writes).toEqual([])
  })

  it('retires pending prepare records after disposal without treating closed UI as a new owner', async () => {
    const f = fixture()
    let release!: () => void
    f.runtime.waitForTerminal.mockImplementationOnce(
      (handle) =>
        new Promise((resolve) => {
          release = () => resolve({ satisfied: true, condition: 'tui-idle', handle })
        })
    )
    const pending = f.controller.prepare(f.scope)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    f.controller.dispose()
    expect(f.writes).toEqual([])
    release()
    expect(await pending).toMatchObject({ state: 'REVOKED' })
    expect(f.rows('tasks')).toEqual([expect.objectContaining({ status: 'failed' })])
    expect(f.runtime.ptyController.kill).toHaveBeenCalledTimes(2)
    expect(f.rows('dispatch_contexts')).toEqual([])
  })

  it('does not let old capture callbacks change a fresh-grant successor or its rows', async () => {
    const f = fixture(),
      old = await f.controller.prepare(f.scope)
    const callbacks = [...f.callbacks]
    f.controller.revoke()
    expect(f.controller.canAuthorize()).toBe(true)
    f.freshGrant()
    const next = await f.controller.prepare(f.scope)
    expect(next).toMatchObject({ state: 'PREPARED' })
    expect(next.operationRef).not.toBe(old.operationRef)
    const before = JSON.stringify([f.rows('runs'), f.rows('tasks')])
    for (const callback of callbacks) {
      callback.complete()
      callback.discard()
    }
    expect(f.controller.read('p')).toMatchObject({
      state: 'PREPARED',
      operationRef: next.operationRef
    })
    expect(JSON.stringify([f.rows('runs'), f.rows('tasks')])).toBe(before)
    expect(await f.controller.submit(old.operationRef!)).toMatchObject({
      reason: 'INVALID_REFERENCE'
    })
    expect(f.writes).toEqual([])
  })

  it('quarantines an uncertain Task commit without replaying or authorizing a successor', async () => {
    const f = fixture(),
      create = f.db.createTask.bind(f.db)
    const taskWrite = vi.spyOn(f.db, 'createTask').mockImplementation((params) => {
      create(params)
      throw new Error('injected post-commit observation failure')
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({
      state: 'QUARANTINED',
      reason: 'COMMIT_OUTCOME_UNKNOWN'
    })
    f.freshGrant()
    expect(await f.controller.prepare(f.scope)).toMatchObject({
      state: 'BLOCKED',
      reason: 'OPERATION_BUSY'
    })
    expect(taskWrite).toHaveBeenCalledTimes(1)
    expect(f.rows('tasks')).toHaveLength(1)
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(f.writes).toEqual([])
  })

  it('blocks the default runtime preflight before capture, processes or database creation', async () => {
    const f = fixture(false),
      blocked = await f.controller.prepare(f.scope)
    expect(blocked).toMatchObject({
      state: 'BLOCKED',
      reason: 'ISOLATED_CHILD_PREFLIGHT_UNPROVEN'
    })
    expect(f.runtime.createTerminal).not.toHaveBeenCalled()
    expect(f.callbacks).toEqual([])
    expect(f.rows('runs')).toEqual([])
    expect(f.rows('tasks')).toEqual([])
    expect(f.writes).toEqual([])
    expect(f.rows('dispatch_contexts')).toEqual([])
    expect(await f.controller.submit(blocked.operationRef!)).toMatchObject({
      reason: 'NOT_PREPARED'
    })
    expect(await f.controller.prepare(f.scope)).toMatchObject({ reason: 'FRESH_GRANT_REQUIRED' })
  })
})
