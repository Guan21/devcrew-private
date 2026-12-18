import { afterEach, describe, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { setupPtyIpcSuite } from './pty-ipc-test-harness'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { registerPtyHandlers, setLocalPtyProvider } from './pty'
import * as admissions from '../run-project-assignment/native-run-admission'
import { makePaneKey } from '../../shared/stable-pane-id'
import {
  makePaneSpawnReservationKey,
  reservePaneSpawn,
  clearPaneSpawnReservation
} from './pty/pane/spawn-reservation'

vi.mock('electron', () => import('./pty-ipc-mock-registry').then((m) => m.electronModuleMock()))
vi.mock('fs', () => import('./pty-ipc-mock-registry').then((m) => m.fsModuleMock()))
vi.mock('node-pty', () => import('./pty-ipc-mock-registry').then((m) => m.nodePtyModuleMock()))
vi.mock('node:child_process', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).childProcessModuleMock(await importOriginal())
)
vi.mock('../opencode/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.openCodeHookServiceModuleMock())
)
vi.mock('../mimo/hook-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.mimoHookServiceModuleMock())
)
vi.mock('../agent-hooks/server', () =>
  import('./pty-ipc-mock-registry').then((m) => m.agentHookServerModuleMock())
)
vi.mock('../pi/titlebar-extension-service', () =>
  import('./pty-ipc-mock-registry').then((m) => m.piTitlebarExtensionModuleMock())
)
vi.mock('../pwsh', () => import('./pty-ipc-mock-registry').then((m) => m.pwshModuleMock()))
vi.mock('../wsl', async (importOriginal) =>
  (await import('./pty-ipc-mock-registry')).wslModuleMock(await importOriginal())
)
vi.mock('../telemetry/client', () =>
  import('./pty-ipc-mock-registry').then((m) => m.telemetryClientModuleMock())
)
vi.mock('../telemetry/classify-error', () =>
  import('./pty-ipc-mock-registry').then((m) => m.classifyErrorModuleMock())
)
vi.mock('../cli/linux-terminal-orca-cli-shim', () =>
  import('./pty-ipc-mock-registry').then((m) => m.linuxCliShimModuleMock())
)
vi.mock('../memory/pty-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.ptyRegistryModuleMock())
)
vi.mock('../agent-hooks/migration-unsupported-pty-state', () =>
  import('./pty-ipc-mock-registry').then((m) => m.migrationUnsupportedPtyModuleMock())
)
vi.mock('../codex/codex-pane-account-registry', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexPaneAccountRegistryModuleMock())
)
vi.mock('../codex/codex-state-db-backfill-recovery', () =>
  import('./pty-ipc-mock-registry').then((m) => m.codexBackfillRecoveryModuleMock())
)

describe('actual spawn wrappers (launch receipt and provider are fixtures; no real PTY)', () => {
  const {
    handlers,
    mainWindow,
    createAgentClaimProvider,
    recoveredAgentClaim,
    recoveredAgentSurface
  } = setupPtyIpcSuite()
  afterEach(() => vi.restoreAllMocks())
  const cwd = resolve('receipt-fixture')
  const args = { cols: 80, rows: 24, cwd, worktreeId: `receipt-repo::${cwd}` }
  function setup(
    entry: 'IPC' | 'runtime',
    spawn: NonNullable<Parameters<typeof createAgentClaimProvider>[0]['spawn']>,
    options: Parameters<typeof createAgentClaimProvider>[0] = {}
  ) {
    const runtime = new OrcaRuntimeService()
    const register = vi.spyOn(runtime, 'registerPty')
    const receipt = { complete: vi.fn(() => true), discard: vi.fn() }
    const capture = vi.spyOn(admissions, 'captureNativeRunLaunch').mockReturnValue(receipt)
    const provider = createAgentClaimProvider({
      ...options,
      spawn,
      authoritativeOwnerListings: false
    })
    Object.assign(provider, { routesFreshSpawnsToLocalProvider: true })
    setLocalPtyProvider(provider as never)
    registerPtyHandlers(mainWindow as never, runtime)
    const controller = (
      runtime as unknown as {
        ptyController: { spawn(input: Record<string, unknown>): Promise<unknown> }
      }
    ).ptyController
    return {
      runtime,
      register,
      receipt,
      capture,
      provider,
      invoke: (input: Record<string, unknown> = args) =>
        entry === 'runtime'
          ? controller.spawn(input)
          : Promise.resolve(handlers.get('pty:spawn')!(null, input))
    }
  }
  describe.each(['IPC', 'runtime'] as const)('%s entry', (entry) => {
    it.each([false, true])(
      'captures before async provider and completes canonical registered metadata; reattach=%s',
      async (isReattach) => {
        let settle!: (result: { id: string; incarnationId: string; isReattach: boolean }) => void
        const spawn = vi.fn(
          (_options: { cwd?: string }) =>
            new Promise((resolve) => {
              settle = resolve
            })
        )
        const f = setup(entry, spawn)
        const pending = f.invoke()
        await vi.waitFor(() => expect(spawn).toHaveBeenCalledOnce())
        expect(f.capture).toHaveBeenCalledExactlyOnceWith(f.runtime, args)
        expect(f.capture.mock.invocationCallOrder[0]).toBeLessThan(
          spawn.mock.invocationCallOrder[0]!
        )
        expect(f.receipt.complete).not.toHaveBeenCalled()
        expect(f.receipt.discard).not.toHaveBeenCalled()
        settle({ id: 'provider-canonical-id', incarnationId: 'provider-incarnation', isReattach })
        const result = await pending
        expect(f.receipt.complete).toHaveBeenCalledExactlyOnceWith({
          ptyId: 'provider-canonical-id',
          incarnationId: 'provider-incarnation',
          cwd: spawn.mock.calls[0]![0].cwd,
          worktreeId: args.worktreeId,
          connectionId: undefined,
          wslDistro: undefined,
          adopted: isReattach
        })
        expect(spawn.mock.calls[0]![0].cwd).toBe(args.cwd.replaceAll('\\', '/'))
        expect(f.register).toHaveBeenCalled()
        expect(f.register.mock.invocationCallOrder[0]).toBeLessThan(
          f.receipt.complete.mock.invocationCallOrder[0]!
        )
        expect(f.receipt.discard).toHaveBeenCalledOnce()
        expect(f.receipt.complete.mock.invocationCallOrder[0]).toBeLessThan(
          f.receipt.discard.mock.invocationCallOrder[0]!
        )
        if (entry === 'runtime') {
          expect(result).toMatchObject({ isReattach })
        }
      }
    )
    it('discards exactly once when the provider rejects, without completing', async () => {
      const spawn = vi.fn(async () => {
        throw new Error('fixture spawn rejected')
      })
      const f = setup(entry, spawn)
      await expect(f.invoke()).rejects.toThrow('fixture spawn rejected')
      expect(f.capture).toHaveBeenCalledOnce()
      expect(f.receipt.complete).not.toHaveBeenCalled()
      expect(f.receipt.discard).toHaveBeenCalledOnce()
    })
    it('discards the losing pane reservation without granting adopted ownership', async () => {
      const f = setup(entry, vi.fn())
      const input = {
        ...args,
        tabId: '11111111-1111-4111-8111-111111111111',
        leafId: '22222222-2222-4222-8222-222222222222'
      }
      const key = makePaneSpawnReservationKey(
        input.worktreeId,
        undefined,
        makePaneKey(input.tabId, input.leafId)
      )!
      const reservation = reservePaneSpawn(key)
      try {
        const pending = f.invoke(
          entry === 'runtime'
            ? {
                ...input,
                adoptedStablePane: {
                  materialized: true,
                  result: {
                    id: 'fixture-reservation-owner',
                    incarnationId: 'fixture-owner-incarnation'
                  },
                  owner: {
                    ptyId: 'fixture-reservation-owner',
                    handle: 'term_fixture_owner',
                    tabId: input.tabId,
                    leafId: input.leafId
                  }
                }
              }
            : input
        )
        reservation.resolve({
          id: 'fixture-reservation-owner',
          incarnationId: 'fixture-owner-incarnation'
        })
        expect(await pending).toMatchObject({ id: 'fixture-reservation-owner', isReattach: true })
        expect(f.capture).toHaveBeenCalledOnce()
        expect(f.provider.spawn).not.toHaveBeenCalled()
        expect(f.receipt.complete).not.toHaveBeenCalled()
        expect(f.receipt.discard).toHaveBeenCalledOnce()
      } finally {
        clearPaneSpawnReservation(key, reservation)
      }
    })
  })
  it('forwards an adopted claim as adopted after the runtime commit', async () => {
    const sessions: { id: string; incarnationId: string; cwd: string; title: string }[] = []
    const spawn = vi.fn(async () => {
      const result = { id: 'fixture-claim-owner', incarnationId: 'fixture-claim-incarnation' }
      sessions.push({ ...result, cwd, title: 'fixture' })
      return result
    })
    const f = setup('runtime', spawn, { sessions })
    const input = {
      ...args,
      agentSessionEnsure: { claim: recoveredAgentClaim, surface: recoveredAgentSurface }
    }
    await expect(f.invoke(input)).resolves.toMatchObject({
      agentSessionEnsure: { disposition: 'created' }
    })
    f.receipt.complete.mockClear()
    f.receipt.discard.mockClear()
    await expect(f.invoke(input)).resolves.toMatchObject({
      agentSessionEnsure: { disposition: 'adopted' },
      isReattach: true
    })
    expect(f.receipt.complete).toHaveBeenCalledOnce()
    expect(f.receipt.complete).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: 'fixture-claim-owner', adopted: true })
    )
    expect(f.receipt.discard).toHaveBeenCalledOnce()
    expect(spawn).toHaveBeenCalledOnce()
  })
})
