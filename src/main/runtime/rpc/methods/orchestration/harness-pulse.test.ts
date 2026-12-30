import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import { isDurableMutation } from '../../../../../shared/orchestration-rpc-contract'
import { readOrchestrationCompatibilityEvidence } from '../../../../../shared/orchestration-compatibility-evidence'
import { ORCHESTRATION_CONTRACT_VERSION } from '../../../../../shared/protocol-version'
import { harnessControl } from '../../../../harness/control'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { OrcaRuntimeRpcServer } from '../../../runtime-rpc'
import { ALL_RPC_METHODS } from '..'
import { mintFleetAgentStatusEvidence } from '../../../../../shared/orchestration-fleet-agent-status-evidence'
import * as structured from './worker/structured-fleet-status'

const method = 'orchestration.harnessPulse'
function fixture() {
  const from = 'term_qa'
  const paneKey = 'tab_qa:leaf'
  const evidence = { terminalHandle: from, paneKey, launchToken: 'fixture-only' }
  const target = {
    run: `run_${randomUUID()}`,
    worktree: 'identity:wt2:local:qa',
    digest: 'a'.repeat(64),
    maxParallel: 1
  }
  const params = {
    protocol: 1,
    from,
    generation: 1,
    seq: 1,
    sessionId: randomUUID(),
    target,
    phase: 'ready',
    executionDigest: 'b'.repeat(64),
    maxStarts: 2,
    maxMinutes: 15,
    tasks: []
  }
  const authority = {
    terminalHandle: from,
    paneKey,
    processIncarnation: 'process-1',
    hostScope: { kind: 'local', hostId: 'local' },
    launchTokenHash: 'fixture-hash'
  }
  const row = {
    id: target.run,
    coordinator_handle: from,
    coordinator_pane_key: paneKey,
    consumer_generation: 1,
    legacy: 0
  }
  const db = {
    getRun: () => row,
    getCurrentRunForPane: () => row,
    getActiveDispatchForIdentity: vi.fn<() => unknown>(),
    findActiveRemoteAttachmentForPane: vi.fn<() => unknown>()
  }
  const runtime = {
    getRuntimeId: () => 'runtime-1',
    getTerminalPaneKey: () => paneKey,
    getOrchestrationDb: () => db,
    verifyOrchestrationCompatibilityCaller: vi.fn((ev: typeof evidence) =>
      ev?.launchToken === evidence.launchToken ? authority : null
    )
  }
  const server = new OrcaRuntimeRpcServer({
    runtime: runtime as unknown as OrcaRuntimeService,
    userDataPath: tmpdir()
  })
  const request = {
    id: 'pulse',
    authToken: server['authToken'],
    method,
    params,
    orchestrationCompatibilityEvidence: evidence,
    orchestrationContractVersion: ORCHESTRATION_CONTRACT_VERSION
  }
  const send = (overrides: Record<string, unknown> = {}) =>
    server['handleMessage'](JSON.stringify({ ...request, ...overrides }))
  return { send, request, server, db, authority, runtime, row, params, evidence }
}

describe(method, () => {
  it('only links a current verified worker request and invalidates the prior notification', async () => {
    const { send, params, runtime, db } = fixture()
    const task = { id: 'implement', taskId: 'task_one', dispatchId: 'ctx_one', state: 'running' }
    const row = {
      ...task,
      worktreeId: 'local-qa',
      runId: params.target.run,
      dispatchStatus: 'dispatched',
      workerState: 'ready',
      workerStage: 'input_accepted',
      resource: { host_scope: null }
    }
    Object.assign(runtime, {
      showManagedWorktree: async () => ({
        id: row.worktreeId,
        hostId: 'local',
        isMainWorktree: false,
        isBare: false,
        identity: { key: 'wt2:local:qa', instanceId: 'qa', executionHostId: 'local' }
      })
    })
    Object.assign(db, { listWorkerTerminalResources: () => [row] })
    const evidence = mintFleetAgentStatusEvidence(
      {
        state: 'blocked',
        agentType: 'codex',
        prompt: '',
        connectionId: null,
        worktreeId: row.worktreeId,
        paneKey: 'pane',
        receivedAt: Date.now(),
        evidenceObservedAt: Date.now(),
        stateStartedAt: Date.now()
      },
      {
        kind: 'worker',
        dispatchId: row.dispatchId,
        terminalHandle: 'terminal',
        paneKey: 'pane',
        processIncarnation: 'process'
      }
    )
    const status = { sessionId: 'session-1', pendingInput: false, pendingApproval: true, evidence }
    const reader = vi.spyOn(structured, 'structuredFleetStatusReader').mockReturnValue(() => status)
    const waitUntil = Date.now() + 60000
    const poll = async (seq: number, attention = 'approval') => {
      expect(
        await send({
          params: {
            ...params,
            phase: 'blocked',
            tasks: [task],
            attentionTaskId: task.taskId,
            attention,
            seq,
            waitUntil
          }
        })
      ).toMatchObject({ ok: true, result: { command: 'wait' } })
      return harnessControl.snapshot(params.target)!
    }
    try {
      const initial = await poll(1)
      expect(initial.attentionSessionId).toBe('session-1')
      expect((await poll(2)).revision).toBe(initial.revision)
      status.sessionId = 'session-2'
      const moved = await poll(3)
      expect(moved.revision).not.toBe(initial.revision)
      expect(moved.attentionSessionId).toBe('session-2')
      expect((await poll(4, 'input')).attentionSessionId).toBeUndefined()
      status.pendingApproval = false
      status.pendingInput = true
      expect((await poll(5, 'input')).attentionSessionId).toBe('session-2')
      evidence.clock.at = 1
      expect((await poll(6, 'input')).attentionSessionId).toBeUndefined()
      reader.mockReturnValue(() => ({ ...status, evidence: undefined }))
      expect((await poll(7, 'input')).attentionSessionId).toBeUndefined()
    } finally {
      reader.mockRestore()
    }
  })
  it('verifies CLI evidence against a live process launch hash on every poll', async () => {
    const { request, db, evidence, params } = fixture()
    const runtime = new OrcaRuntimeService()
    const terminal = {
      runtimeId: runtime.getRuntimeId(),
      terminalHandle: params.from,
      paneKey: evidence.paneKey,
      hostScope: { kind: 'local', hostId: 'local' } as const,
      ptyId: 'pty-qa',
      worktreeId: 'tree-qa',
      processIncarnation: 'process-qa',
      launchTokenHash: createHash('sha256').update(evidence.launchToken).digest('hex')
    }
    vi.spyOn(runtime, 'getOrchestrationDb').mockReturnValue(
      db as unknown as ReturnType<typeof runtime.getOrchestrationDb>
    )
    vi.spyOn(runtime, 'getTerminalPaneKey').mockReturnValue(evidence.paneKey)
    const authority = vi
      .spyOn(runtime, 'getOrchestrationDispatchAuthority')
      .mockReturnValue(terminal)
    const server = new OrcaRuntimeRpcServer({ runtime, userDataPath: tmpdir() })
    const local = readOrchestrationCompatibilityEvidence({
      ORCA_TERMINAL_HANDLE: params.from,
      ORCA_PANE_KEY: evidence.paneKey,
      ORCA_AGENT_LAUNCH_TOKEN: evidence.launchToken
    })
    expect(local).toEqual(evidence)
    const poll = (seq: number) =>
      server['handleMessage'](
        JSON.stringify({
          ...request,
          authToken: server['authToken'],
          params: { ...params, seq },
          orchestrationCompatibilityEvidence: local
        })
      )
    expect(await poll(1)).toMatchObject({ ok: true, result: { command: 'wait' } })
    authority.mockReturnValue({ ...terminal, launchTokenHash: 'rotated' })
    expect(await poll(2)).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
    authority.mockReturnValue(null)
    expect(await poll(2)).toMatchObject({ ok: false, error: { code: 'consumer_fenced' } })
  })
  it('registers an ephemeral method that only accepts authenticated, live local coordinator calls', async () => {
    const { send, params, runtime, evidence, authority } = fixture()
    expect(ALL_RPC_METHODS.some((m) => m.name === method)).toBe(true)
    expect(isDurableMutation(method, params)).toBe(false)
    const deliver = vi.spyOn(harnessControl, 'pulse')
    try {
      expect(await send()).toMatchObject({ ok: true, result: { command: 'wait', seq: 1 } })
      expect(harnessControl.snapshot(params.target)).toMatchObject({ runtimeId: 'runtime-1' })
      expect(
        await send({ params: { ...params, seq: 2, attentionSessionId: 'forged' } })
      ).toMatchObject({ ok: false })
      expect(runtime.verifyOrchestrationCompatibilityCaller).toHaveBeenCalledWith(evidence, {
        currentRuntimeLaunchSufficient: true
      })
      expect(await send({ params: { ...params, seq: 2 } })).toMatchObject({
        ok: true,
        result: { command: 'wait', seq: 2 }
      })
      expect(deliver.mock.calls[1][1]).toBe(deliver.mock.calls[0][1])
      authority.processIncarnation = 'process-2'
      expect(await send({ params: { ...params, seq: 3 } })).toMatchObject({ ok: false })
      expect(deliver.mock.calls[2][1]).not.toBe(deliver.mock.calls[0][1])
    } finally {
      deliver.mockRestore()
    }
  })
  it('refuses forged transport markers through the dispatcher and paired streaming route', async () => {
    const { request, server, runtime, send } = fixture()
    const forged = { ...request, authenticatedLocalSocket: true }
    expect(await send({ authToken: 'bad' })).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' }
    })
    expect(
      await send({ params: { ...request.params, authenticatedLocalSocket: true } })
    ).toMatchObject({ ok: false })
    expect(await server['dispatcher'].dispatch(forged)).toMatchObject({ ok: false })
    expect(
      await server['dispatcher'].dispatch(forged, {
        clientKind: 'runtime',
        clientId: 'desktop-renderer'
      })
    ).toMatchObject({ ok: false })
    for (const clientKind of ['runtime', 'mobile'] as const) {
      const replies: string[] = []
      await server['dispatcher'].dispatchStreaming(forged, (x) => replies.push(x), {
        clientKind,
        connectionId: 'paired'
      })
      expect(JSON.parse(replies[0])).toMatchObject({ ok: false })
    }
    expect(runtime.verifyOrchestrationCompatibilityCaller).not.toHaveBeenCalled()
  })
  it('rejects missing evidence, untrusted hosts, stale bindings and active worker identities before delivery', async () => {
    const deliver = vi.spyOn(harnessControl, 'pulse')
    try {
      const { send, params, evidence } = fixture()
      for (const badEvidence of [
        undefined,
        { ...evidence, launchToken: 'stale' },
        { ...evidence, terminalHandle: 'term_foreign' },
        { ...evidence, paneKey: 'other' }
      ]) {
        expect(await send({ orchestrationCompatibilityEvidence: badEvidence })).toMatchObject({
          ok: false
        })
      }
      expect(await send({ params: { ...params, protocol: 2 } })).toMatchObject({ ok: false })
      for (const change of [
        (f: ReturnType<typeof fixture>) => {
          f.authority.hostScope.kind = 'ssh'
        },
        (f: ReturnType<typeof fixture>) => {
          f.authority.hostScope.kind = 'wsl'
        },
        (f: ReturnType<typeof fixture>) => {
          f.authority.paneKey = 'reminted'
        },
        (f: ReturnType<typeof fixture>) => {
          f.authority.terminalHandle = 'term_other'
        },
        (f: ReturnType<typeof fixture>) => {
          f.authority.processIncarnation = ''
        },
        (f: ReturnType<typeof fixture>) => {
          f.row.legacy = 1
        },
        (f: ReturnType<typeof fixture>) => {
          f.row.id = 'run_changed'
        },
        (f: ReturnType<typeof fixture>) => {
          f.row.consumer_generation++
        },
        (f: ReturnType<typeof fixture>) => {
          f.row.coordinator_handle = 'term_other'
        },
        (f: ReturnType<typeof fixture>) => {
          f.row.coordinator_pane_key = 'other'
        },
        (f: ReturnType<typeof fixture>) => {
          f.db.getActiveDispatchForIdentity.mockReturnValue({})
        },
        (f: ReturnType<typeof fixture>) => {
          f.db.findActiveRemoteAttachmentForPane.mockReturnValue({})
        }
      ]) {
        const f = fixture()
        change(f)
        expect(await f.send()).toMatchObject({ ok: false })
      }
      expect(deliver).not.toHaveBeenCalled()
    } finally {
      deliver.mockRestore()
    }
  })
})
