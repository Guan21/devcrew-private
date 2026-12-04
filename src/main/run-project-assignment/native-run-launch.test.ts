import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { ORCHESTRATION_RUN_METHODS } from '../runtime/rpc/methods/orchestration/runs/runs'
import {
  attachNativeRunAdmissions,
  captureNativeRunLaunch,
  inspectNativeRunAdmission,
  invalidateNativeRunAdmissions,
  nativeRunExecutionIdentity
} from './native-run-admission'
import type { ProjectResourceAuthorizationSource } from './project-resource-authorization'
import * as admissions from './native-run-admission'
import type { LocalRuntimeInspection } from './run-eligibility'
import * as agentTeams from '../runtime/orca-runtime-agent-teams-launch-plan'

describe('native launch wiring (source, PTY provider and hook evidence are fixtures)', () => {
  const cleanups: (() => void)[] = []
  afterEach(() =>
    cleanups
      .splice(0)
      .toReversed()
      .forEach((f) => f())
  )
  function fixture() {
    const root = mkdtempSync(join(tmpdir(), 'native-launch-'))
    cleanups.push(() => rmSync(root, { recursive: true, force: true }))
    const canonicalRoot = realpathSync.native(root)
    const stat = statSync(root, { bigint: true })
    const workspaceId = 'folder:fixture'
    const request = {
      projectId: 'fixture-project',
      worktreeId: workspaceId,
      root,
      cwd: root,
      realm: 'native',
      hostId: 'local'
    }
    let epoch = 'fixture-owner-epoch'
    let revoke = () => {}
    const source: ProjectResourceAuthorizationSource = {
      resolveLaunchRequest: () => request,
      resolve: () => ({
        ...request,
        canonicalRoot,
        resourceId: `${stat.dev}:${stat.ino}`,
        ownershipEpoch: epoch,
        expiresAt: 1000
      }),
      subscribe: (f) => {
        revoke = f
        return () => {}
      }
    }
    const runtime = new OrcaRuntimeService(null, undefined, {
      attestAgentHookCompatibilityAuthority: ({ paneKey }) => ({
        paneKey,
        source: 'hydrated_commitment'
      })
    })
    const db = new OrchestrationDb(':memory:')
    cleanups.push(() => db.close())
    runtime.setOrchestrationDb(db)
    vi.spyOn(
      runtime as unknown as LocalRuntimeInspection,
      'getWorkspaceSessionHostIdForWorktree'
    ).mockReturnValue('local')
    const dispose = attachNativeRunAdmissions(
      runtime,
      () => true,
      () => 0,
      source
    )
    cleanups.push(dispose)
    const pane = '11111111-1111-4111-8111-111111111111:22222222-2222-4222-8222-222222222222'
    const [tabId, leafId] = pane.split(':')
    function register() {
      runtime.registerPty(
        'fixture-pty',
        workspaceId,
        null,
        {
          tabId,
          leafId,
          incarnationId: 'fixture-incarnation' as never,
          agentLaunchAuthority: { launchToken: 'fixture-secret', launchAgent: 'codex' }
        },
        false
      )
      const host = runtime as unknown as {
        ptysById: Map<string, never>
        issuePtyHandle(pty: never): string
      }
      return host.issuePtyHandle(host.ptysById.get('fixture-pty')!)
    }
    async function run(handle: string) {
      const method = ORCHESTRATION_RUN_METHODS.find((m) => m.name === 'orchestration.runCreate')!
      const result = (await method.handler(
        method.params!.parse({ from: handle, objective: 'private' }),
        {
          runtime,
          orchestrationCompatibilityEvidence: {
            terminalHandle: handle,
            paneKey: pane,
            launchToken: 'fixture-secret'
          }
        }
      )) as { run: { id: string } }
      return result.run.id
    }
    const release = vi.fn()
    function launchTerminal(beforeReturn = () => {}, isReattach = false) {
      const internal = runtime as unknown as Record<string, unknown>
      internal.resolveTerminalWorkspaceLaunchScope = vi.fn(async () => ({
        id: workspaceId,
        path: root,
        connectionId: null,
        repo: null,
        folderWorkspace: null
      }))
      internal.resolveAgentTerminalCreateOptions = vi.fn(async (_workspace, opts) => opts)
      internal.buildTerminalWorkspaceEnv = vi.fn((_workspace, env) => env)
      internal.publishPtyBackedMobileSessionTerminal = vi.fn()
      runtime.setPtyController({
        claimStablePaneCreate: () => release,
        spawn: vi.fn(async () => {
          beforeReturn()
          return { id: 'fixture-pty', incarnationId: 'fixture-incarnation', isReattach }
        }),
        write: () => true,
        kill: () => false,
        getForegroundProcess: async () => null
      })
      return runtime.createTerminal(workspaceId, {
        presentation: 'background',
        tabId,
        leafId,
        command: 'fixture',
        launchAgent: 'codex',
        launchToken: 'fixture-secret',
        launchConfig: { agent: 'codex' } as never
      })
    }
    return {
      root,
      runtime,
      source,
      request,
      register,
      run,
      dispose,
      launchTerminal,
      release,
      revoke: () => revoke(),
      changeEpoch: () => {
        epoch = 'replacement'
      }
    }
  }
  it('binds a Main-private launch receipt to real runtime registration and committed Run admission', async () => {
    const f = fixture()
    const attempt = captureNativeRunLaunch(f.runtime, {
      worktreeId: f.request.worktreeId,
      cwd: f.root
    })
    const handle = f.register()
    expect(
      attempt?.complete({
        ptyId: 'fixture-pty',
        incarnationId: 'fixture-incarnation',
        handle,
        cwd: f.root,
        adopted: false
      })
    ).toBe(true)
    const id = await f.run(handle)
    expect(inspectNativeRunAdmission(f.runtime, id)).not.toBeNull()
    expect(nativeRunExecutionIdentity(f.runtime, id).availability).toBe('unavailable')
    f.revoke()
    expect(inspectNativeRunAdmission(f.runtime, id)).toBeNull()
  })
  it('fences delayed completion after global or scoped invalidation', () => {
    const f = fixture()
    for (const pty of [undefined, 'fixture-pty']) {
      const attempt = captureNativeRunLaunch(f.runtime, {
        worktreeId: f.request.worktreeId,
        cwd: f.root
      })
      const handle = f.register()
      invalidateNativeRunAdmissions(f.runtime, pty)
      expect(
        attempt?.complete({
          ptyId: 'fixture-pty',
          incarnationId: 'fixture-incarnation',
          handle,
          cwd: f.root,
          adopted: false
        })
      ).toBe(false)
    }
  })
  it.each(['adopted', 'wsl', 'cwd', 'host', 'workspace', 'epoch', 'dispose'])(
    'rejects completion after %s mismatch',
    (kind) => {
      const f = fixture()
      const attempt = captureNativeRunLaunch(f.runtime, {
        worktreeId: f.request.worktreeId,
        cwd: f.root
      })
      const handle = f.register()
      if (kind === 'epoch') {
        f.changeEpoch()
      }
      if (kind === 'dispose') {
        f.dispose()
      }
      expect(
        attempt?.complete({
          ptyId: 'fixture-pty',
          incarnationId: 'fixture-incarnation',
          handle,
          cwd: kind === 'cwd' ? join(f.root, 'wrong') : f.root,
          adopted: kind === 'adopted',
          wslDistro: kind === 'wsl' ? 'fixture' : undefined,
          connectionId: kind === 'host' ? 'foreign' : undefined,
          worktreeId: kind === 'workspace' ? 'wrong' : f.request.worktreeId
        })
      ).toBe(false)
    }
  )
  it('does not resolve authorization or probe paths without an enabled source', () => {
    const runtime = new OrcaRuntimeService()
    cleanups.push(
      attachNativeRunAdmissions(
        runtime,
        () => true,
        () => 0
      )
    )
    expect(captureNativeRunLaunch(runtime, { worktreeId: 'untrusted', cwd: 'missing' })).toBeNull()
    const f = fixture()
    expect(
      captureNativeRunLaunch(f.runtime, {
        worktreeId: f.request.worktreeId,
        connectionId: 'ssh',
        cwd: f.root
      })
    ).toBeNull()
    expect(captureNativeRunLaunch(f.runtime, { worktreeId: 'wrong', cwd: f.root })).toBeNull()
  })
  it('fences source revocation during the private workspace selection callback', () => {
    const f = fixture()
    vi.spyOn(f.source, 'resolveLaunchRequest').mockImplementation(() => {
      f.revoke()
      return f.request
    })
    expect(
      captureNativeRunLaunch(f.runtime, { worktreeId: f.request.worktreeId, cwd: f.root })
    ).toBeNull()
  })
  it('releases the stable pane exactly once when background preparation fails', async () => {
    const f = fixture()
    const spy = vi
      .spyOn(agentTeams, 'buildRuntimeAgentTeamsLaunchPlan')
      .mockRejectedValue(new Error('fixture preparation failure'))
    cleanups.push(() => spy.mockRestore())
    await expect(f.launchTerminal()).rejects.toThrow('fixture preparation failure')
    expect(f.release).toHaveBeenCalledTimes(1)
  })
  it.each(['fresh', 'invalidated', 'reattached'])(
    'runs the real background createTerminal method with a %s fixture PTY',
    async (kind) => {
      const f = fixture()
      const completions: boolean[] = []
      const original = admissions.captureNativeRunLaunch
      const spy = vi.spyOn(admissions, 'captureNativeRunLaunch').mockImplementation((...args) => {
        const attempt = original(...args)
        return (
          attempt && {
            discard: () => attempt.discard(),
            complete: (actual) => {
              const accepted = attempt.complete(actual)
              completions.push(accepted)
              return accepted
            }
          }
        )
      })
      cleanups.push(() => spy.mockRestore())
      const result = await f.launchTerminal(() => {
        if (kind === 'invalidated') {
          invalidateNativeRunAdmissions(f.runtime)
        }
      }, kind === 'reattached')
      expect(result.ptyId).toBe('fixture-pty')
      expect(completions).toEqual([kind === 'fresh'])
      expect(nativeRunExecutionIdentity(f.runtime, 'unknown').availability).toBe('unavailable')
    }
  )
})
