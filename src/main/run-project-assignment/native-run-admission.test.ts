import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { ORCHESTRATION_RUN_METHODS } from '../runtime/rpc/methods/orchestration/runs/runs'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime/runtime-terminal-contracts'
import type { LocalRuntimeInspection } from './run-eligibility'
import { RunAssignmentController } from './controller'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import {
  attachNativeRunAdmissions,
  invalidateNativeRunAdmissions,
  inspectNativeRunAdmission,
  nativeRunExecutionIdentity
} from './native-run-admission'

const pane = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222'
const secret = 'fixture-launch-secret'
const hash = createHash('sha256').update(secret).digest('hex')

describe('opt-in native Run admission (terminal and hook evidence are fixtures)', () => {
  const cleanups: (() => void)[] = []
  afterEach(() => {
    for (const cleanup of cleanups.splice(0).toReversed()) {
      cleanup()
    }
  })

  function fixture(activate = true) {
    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())
    let attested = true
    let enabled = true
    let authority: OrchestrationCompatibilityTerminalAuthority | null = null
    const runtime = new OrcaRuntimeService(null, undefined, {
      attestAgentHookCompatibilityAuthority: ({ paneKey, launchTokenHash }) =>
        attested && paneKey === authority?.paneKey && launchTokenHash === hash
          ? { paneKey, source: 'hydrated_commitment' }
          : null
    })
    runtime.setOrchestrationDb(db)
    const local = runtime as unknown as LocalRuntimeInspection
    vi.spyOn(local, 'getWorkspaceSessionHostIdForWorktree').mockReturnValue('local')
    authority = {
      runtimeId: local.runtimeId,
      terminalHandle: 'term_coord',
      ptyId: 'fixture-pty',
      worktreeId: 'folder:fixture',
      processIncarnation: 'fixture-process-1',
      paneKey: pane,
      launchTokenHash: hash,
      hostScope: { kind: 'local', hostId: 'local' }
    }
    const originalAuthority = authority
    vi.spyOn(runtime, 'getOrchestrationDispatchAuthority').mockImplementation(() => authority)
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === authority?.terminalHandle ? authority.paneKey : null
    )
    let now = 0
    const attach = () => {
      const dispose = attachNativeRunAdmissions(
        runtime,
        () => enabled,
        () => now
      )
      cleanups.push(dispose)
      return dispose
    }
    const dispose = activate ? attach() : () => {}
    const evidence = { terminalHandle: 'term_coord', paneKey: pane, launchToken: secret }
    async function call(kind: 'runCreate' | 'runUse', params: Record<string, unknown> = {}) {
      const method = ORCHESTRATION_RUN_METHODS.find((m) => m.name === `orchestration.${kind}`)!
      const input = { from: 'term_coord', objective: 'private', ...params }
      return (await method.handler(method.params!.parse(input), {
        runtime,
        orchestrationCompatibilityEvidence: evidence
      })) as { run: { id: string } }
    }
    return {
      db,
      runtime,
      call,
      attach,
      dispose,
      evidence,
      change: (patch: Partial<OrchestrationCompatibilityTerminalAuthority>) => {
        authority = { ...authority!, ...patch }
      },
      exit: () => {
        authority = null
      },
      restore: () => {
        authority = originalAuthority
      },
      expire: () => {
        now += 60_000
      },
      disable: () => {
        enabled = false
      },
      enable: () => {
        enabled = true
      },
      untrustHook: () => {
        attested = false
      }
    }
  }

  it('records only a committed RPC admission, without promoting Project/Task/Agent proof', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    const lease = inspectNativeRunAdmission(f.runtime, run.id)
    expect(lease?.epoch).toBeTypeOf('string')
    expect(nativeRunExecutionIdentity(f.runtime, run.id)).toEqual({
      availability: 'unavailable',
      reason: 'missing_authorized_project_root'
    })
    expect(JSON.stringify(lease)).not.toContain(secret)
    expect(JSON.stringify(lease)).not.toContain(hash)
    expect(JSON.stringify(lease)).not.toContain('folder:')
    const task = f.db.createTask({ runId: run.id, spec: 'private' })
    f.db.updateTaskStatus(task.id, 'completed')
    expect(nativeRunExecutionIdentity(f.runtime, run.id).availability).toBe('unavailable')
    expect(inspectNativeRunAdmission(f.runtime, 'other-run')).toBeNull()
  })

  it('stays absent by default and does not backfill ordinary mutable Run rows', async () => {
    const f = fixture(false)
    const { run } = await f.call('runCreate')
    f.attach()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    expect(nativeRunExecutionIdentity(f.runtime, run.id).reason).toBe('missing_native_admission')
  })

  it('uses real runtime PTY registration/resolution with fixture launch evidence, without a PTY spawn', async () => {
    const f = fixture()
    vi.mocked(f.runtime.getOrchestrationDispatchAuthority).mockRestore()
    vi.mocked(f.runtime.getTerminalPaneKey).mockRestore()
    const [tabId, leafId] = pane.split(':')
    f.runtime.registerPty(
      'fixture-pty',
      'folder:fixture',
      null,
      {
        tabId,
        leafId,
        incarnationId: 'fixture-native' as never,
        agentLaunchAuthority: { launchToken: secret, launchAgent: 'codex' }
      },
      false
    )
    const host = f.runtime as unknown as {
      ptysById: Map<string, never>
      issuePtyHandle(pty: never): string
    }
    const handle = host.issuePtyHandle(host.ptysById.get('fixture-pty')!)
    f.evidence.terminalHandle = handle
    const { run } = await f.call('runCreate', { from: handle })
    const before = inspectNativeRunAdmission(f.runtime, run.id)
    expect(before).not.toBeNull()
    f.runtime.onPtyExit('fixture-pty', 0, 'old-incarnation' as never)
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toEqual(before)
    f.runtime.onPtyExit('fixture-pty', 0, 'fixture-native' as never)
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    expect(nativeRunExecutionIdentity(f.runtime, run.id).availability).toBe('unavailable')
  })

  it('scopes invalidation to the exact runtime/PTY and requires explicit fresh admission after revoke', async () => {
    const f = fixture()
    const other = fixture()
    const { run } = await f.call('runCreate')
    const { run: otherRun } = await other.call('runCreate')
    const before = inspectNativeRunAdmission(f.runtime, run.id)
    invalidateNativeRunAdmissions(f.runtime, 'other-pty')
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toEqual(before)
    invalidateNativeRunAdmissions(f.runtime)
    invalidateNativeRunAdmissions(f.runtime)
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    expect(inspectNativeRunAdmission(other.runtime, otherRun.id)).not.toBeNull()
    await f.call('runUse', { id: run.id })
    expect(inspectNativeRunAdmission(f.runtime, run.id)?.epoch).not.toBe(before?.epoch)
    expect(nativeRunExecutionIdentity(f.runtime, run.id).availability).toBe('unavailable')
  })

  it.each([
    ['runtime', { runtimeId: 'other-runtime' }],
    ['host', { hostScope: { kind: 'local', hostId: 'other-host' } }],
    ['realm', { hostScope: { kind: 'wsl', hostId: 'local', distro: 'Ubuntu' } }],
    ['workspace', { worktreeId: 'folder:other' }],
    ['process', { processIncarnation: 'fixture-process-2' }],
    ['PTY', { ptyId: 'replacement-pty' }],
    ['token', { launchTokenHash: null }],
    ['pane', { paneKey: 'different-pane' }]
  ] as const)(
    'retires an admission after %s changes and cannot revive it by restoring fields',
    async (_name, patch) => {
      const f = fixture()
      const { run } = await f.call('runCreate')
      expect(inspectNativeRunAdmission(f.runtime, run.id)).not.toBeNull()
      f.change(patch as Partial<OrchestrationCompatibilityTerminalAuthority>)
      expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
      f.restore()
      expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    }
  )

  it('requires existing hook attestation; never uses a current-launch bypass', async () => {
    const f = fixture()
    f.untrustHook()
    const { run } = await f.call('runCreate')
    expect(f.db.getRun(run.id)).toBeDefined()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it('retires synchronously at the host even when launch fields recover before the next read', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    const host = f.runtime as unknown as {
      retirePtyAgentLaunchAuthority(id: string): void
    }
    host.retirePtyAgentLaunchAuthority('fixture-pty')
    f.restore()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it('does not recover a prior admission after lost contact is followed by live evidence', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    f.runtime.markPtyLivenessUnverifiable('fixture-pty', 'fixture-lost-contact')
    f.runtime.markPtyLivenessLive('fixture-pty')
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    expect(f.runtime.getPtyLivenessVerdict('fixture-pty')?.status).toBe('live')
  })

  it('cannot issue a fresh observation while the host reports lost contact', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    f.runtime.markPtyLivenessUnverifiable('fixture-pty', 'fixture-lost-contact')
    await f.call('runUse', { id: run.id })
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    f.runtime.markPtyLivenessLive('fixture-pty')
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    await f.call('runUse', { id: run.id })
    expect(inspectNativeRunAdmission(f.runtime, run.id)).not.toBeNull()
  })

  it('retires at a workspace rebind even when the original workspace is restored', async () => {
    const f = fixture()
    const host = f.runtime as unknown as {
      recordPtyWorktree(id: string, worktree: string): unknown
    }
    host.recordPtyWorktree('fixture-pty', 'folder:fixture')
    const { run } = await f.call('runCreate')
    host.recordPtyWorktree('fixture-pty', 'folder:other')
    host.recordPtyWorktree('fixture-pty', 'folder:fixture')
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it('retires on a real controller-inventory sweep before a disconnected fixture PTY returns', async () => {
    const f = fixture()
    const host = f.runtime as unknown as {
      recordPtyWorktree(id: string, worktree: string, state: object): unknown
      refreshPtyWorktreeRecordsWithControllerInventory(worktrees: unknown[]): Promise<unknown>
    }
    host.recordPtyWorktree('fixture-pty', 'folder:fixture', { connected: true })
    f.runtime.setPtyController({
      listProcesses: async () => [],
      hasPty: () => false
    } as never)
    const { run } = await f.call('runCreate')
    await host.refreshPtyWorktreeRecordsWithControllerInventory([])
    host.recordPtyWorktree('fixture-pty', 'folder:fixture', { connected: true })
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it.each([
    { connected: false },
    { connectionId: 'foreign-host' },
    { isWsl: true },
    { wslDistro: 'foreign-realm' },
    { incarnationId: 'replacement' },
    { paneKey: 'replacement-pane' }
  ])('retires at the host identity transition before fields are restored: %j', async (patch) => {
    const f = fixture()
    const host = f.runtime as unknown as {
      recordPtyWorktree(id: string, worktree: string, state?: object): unknown
    }
    host.recordPtyWorktree('fixture-pty', 'folder:fixture', {
      connected: true,
      connectionId: null,
      isWsl: false,
      wslDistro: null,
      incarnationId: 'original',
      paneKey: pane
    })
    const { run } = await f.call('runCreate')
    host.recordPtyWorktree('fixture-pty', 'folder:fixture', patch)
    host.recordPtyWorktree('fixture-pty', 'folder:fixture', {
      connected: true,
      connectionId: null,
      isWsl: false,
      wslDistro: null,
      incarnationId: 'original',
      paneKey: pane
    })
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it.each([
    { ptyId: '' },
    { launchTokenHash: null },
    { processIncarnation: null },
    { hostScope: { kind: 'local', hostId: 'other-host' } },
    { hostScope: { kind: 'wsl', hostId: 'local', distro: 'Ubuntu' } }
  ] as const)(
    'refuses an initial native admission with incomplete or foreign authority %j',
    async (patch) => {
      const f = fixture()
      f.change(patch as Partial<OrchestrationCompatibilityTerminalAuthority>)
      const { run } = await f.call('runCreate')
      expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
      expect(nativeRunExecutionIdentity(f.runtime, run.id).availability).toBe('unavailable')
    }
  )

  it('bounds volatile retention and evicts old admissions without renewing them on reads', async () => {
    const f = fixture()
    const first = await f.call('runCreate')
    for (let index = 0; index < 100; index++) {
      const nextPane = `${randomUUID()}:${randomUUID()}`
      f.change({ paneKey: nextPane })
      f.evidence.paneKey = nextPane
      await f.call('runCreate')
    }
    f.restore()
    expect(inspectNativeRunAdmission(f.runtime, first.run.id)).toBeNull()
  })

  it('deduplicates current admission but replaces expired epochs only on explicit admission', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    const before = inspectNativeRunAdmission(f.runtime, run.id)
    await f.call('runUse', { id: run.id })
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toEqual(before)
    f.expire()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    await f.call('runUse', { id: run.id })
    expect(inspectNativeRunAdmission(f.runtime, run.id)?.epoch).not.toBe(before?.epoch)
  })

  it('rebinds through the real RPC and gives the new coordinator a different admission epoch', async () => {
    const f = fixture()
    const { run } = await f.call('runCreate')
    const before = inspectNativeRunAdmission(f.runtime, run.id)
    f.change({ terminalHandle: 'term_new' })
    f.evidence.terminalHandle = 'term_new'
    await f.call('runUse', { id: run.id, from: 'term_new' })
    expect(f.db.getRun(run.id)?.consumer_generation).toBe(2)
    expect(inspectNativeRunAdmission(f.runtime, run.id)?.epoch).toBeTypeOf('string')
    expect(inspectNativeRunAdmission(f.runtime, run.id)?.epoch).not.toBe(before?.epoch)
  })

  it.each(['timeout', 'host retirement', 'authorization mutation'])(
    'rejects a delayed Main mutation after %s',
    async (reason) => {
      const f = fixture()
      installRunProjectAssignmentSchema(f.db.db)
      const { run } = await f.call('runCreate')
      const ledger = new RunProjectAssignmentLedger(f.db.db)
      const frame = { url: 'file:///candidate/index.html' }
      const contents = Object.assign(new EventEmitter(), {
        session: {},
        mainFrame: frame,
        getURL: () => frame.url,
        isDestroyed: () => false
      })
      const controller = new RunAssignmentController({
        window: { webContents: contents, isDestroyed: () => false } as never,
        exactURL: frame.url,
        enabled: () => true,
        profile: 'isolated-development',
        ledger,
        listRunIds: () => [run.id],
        inspectRun: () =>
          JSON.stringify([
            f.db.getRun(run.id)?.consumer_generation,
            inspectNativeRunAdmission(f.runtime, run.id)?.epoch ?? null
          ]),
        executionIdentity: (id) => nativeRunExecutionIdentity(f.runtime, id),
        projects: () => [{ id: 'project', label: 'Fixture Project' }],
        subscribeCatalog: () => () => {},
        confirm: async () => {
          await Promise.resolve()
          if (reason === 'timeout') {
            f.expire()
          } else if (reason === 'host retirement') {
            const host = f.runtime as unknown as { retirePtyAgentLaunchAuthority(id: string): void }
            host.retirePtyAgentLaunchAuthority('fixture-pty')
          } else {
            invalidateNativeRunAdmissions(f.runtime)
          }
          return true
        }
      })
      cleanups.push(() => controller.dispose())
      contents.emit('did-finish-load')
      const event = { sender: contents, senderFrame: frame } as never
      let selected = controller.select(event, { runId: run.id, projectId: 'project' })
      expect(selected.view.executionIdentity?.reason).toBe('missing_authorized_project_root')
      await controller.mutate(event, { selectionId: selected.selectionId, action: 'assign' })
      selected = controller.select(event, { runId: run.id, projectId: null })
      await expect(
        controller.mutate(event, {
          selectionId: selected.selectionId,
          action: 'revoke'
        })
      ).rejects.toThrow('Assignment unavailable')
      expect(ledger.state(run.id)?.revision).toBe(1)
      const after = controller.select(event, { runId: run.id, projectId: 'project' })
      expect(after.view.status).toBe('needs_reconfirmation')
      expect(after.view.executionIdentity?.reason).toBe('missing_native_admission')
      expect(after.view.trustedExecution).toBe('unavailable')
    }
  )

  it('fences replacement Runs and direct database rebinds without inventing new admissions', async () => {
    const f = fixture()
    const first = await f.call('runCreate')
    const second = await f.call('runCreate')
    expect(inspectNativeRunAdmission(f.runtime, first.run.id)).toBeNull()
    expect(inspectNativeRunAdmission(f.runtime, second.run.id)).not.toBeNull()
    f.db.bindRun({
      runId: second.run.id,
      coordinatorHandle: 'term_other',
      coordinatorPaneKey: 'other'
    })
    expect(inspectNativeRunAdmission(f.runtime, second.run.id)).toBeNull()
  })

  it('retires exit, disabled policy and disposal; a fresh attachment has no recovery claim', async () => {
    const f = fixture()
    let { run } = await f.call('runCreate')
    f.disable()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    f.enable()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    ;({ run } = await f.call('runCreate'))
    f.dispose()
    f.attach()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
    ;({ run } = await f.call('runCreate'))
    f.exit()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })

  it('does not create an admission on a rolled back transaction', async () => {
    const f = fixture()
    f.db.db.exec(
      "CREATE TRIGGER fixture_reject BEFORE INSERT ON runs BEGIN SELECT RAISE(ABORT, 'fixture reject'); END"
    )
    await expect(f.call('runCreate')).rejects.toThrow('fixture reject')
    expect(f.db.listRuns().runs).toHaveLength(1) // retained adopted legacy Run only
    for (const row of f.db.listRuns().runs) {
      expect(inspectNativeRunAdmission(f.runtime, row.id)).toBeNull()
    }
  })

  it('keeps an already committed Run usable when the optional post-commit verifier throws', async () => {
    const f = fixture()
    const verify = f.runtime.verifyOrchestrationCompatibilityCaller.bind(f.runtime)
    vi.spyOn(f.runtime, 'verifyOrchestrationCompatibilityCaller')
      .mockImplementationOnce(verify)
      .mockImplementationOnce(() => {
        throw new Error('fixture observer failure')
      })
    const { run } = await f.call('runCreate')
    expect(f.db.getRun(run.id)).toBeDefined()
    expect(inspectNativeRunAdmission(f.runtime, run.id)).toBeNull()
  })
})
