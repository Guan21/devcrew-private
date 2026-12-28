import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { harnessControl } from '../../../../../harness/control'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { RunRow } from '../../../../orchestration/types'
import type { ResolvedWorktree } from '../../../../runtime-worktree-path-identity'
import type { RpcContext } from '../../../core'
import {
  consumeStudioApproval,
  guardStudioPlacement,
  supportsWorkerModelEvidence
} from './worker-model-evidence'

const settings = {
  agentDefaultArgs: { codex: '' },
  experimentalNativeChat: true,
  experimentalStructuredNativeChat: true,
  openAgentTabsInChatByDefault: true
}
const worktree = 'identity:wt2:local:qa'
const tree = {
  id: 'qa',
  isMainWorktree: false,
  isBare: false,
  hostId: 'local',
  path: resolve('qa'),
  identity: { executionHostId: 'local', key: 'wt2:local:qa', instanceId: 'qa' }
} as ResolvedWorktree
const run = {
  id: 'run_1',
  legacy: 0,
  consumer_generation: 1,
  coordinator_handle: 'term_1',
  coordinator_pane_key: 'pane_1'
} as RunRow
const params = {
  task: 'task_1',
  from: 'term_1',
  agent: 'codex',
  model: 'gpt-test',
  worktree,
  run: run.id,
  requireModelEvidence: true as const
}

function localContext() {
  const authority = {
    terminalHandle: params.from,
    paneKey: run.coordinator_pane_key,
    processIncarnation: 'pid-A',
    hostScope: { kind: 'local', hostId: 'local' }
  }
  const db = {
    getCurrentRunForPane: () => run,
    getActiveDispatchForIdentity: () => null,
    findActiveRemoteAttachmentForPane: () => null
  }
  const runtime = {
    getTerminalPaneKey: () => authority.paneKey,
    getRuntimeId: () => 'runtime',
    verifyOrchestrationCompatibilityCaller: () => authority,
    getOrchestrationDb: () => db,
    getClientSettings: () => settings,
    showManagedWorktree: async () => tree,
    getStructuredAgentSessionCreateSupport: async () => ({ supported: true })
  } as unknown as OrcaRuntimeService
  return {
    runtime,
    authenticatedLocalSocket: true,
    orchestrationCompatibilityEvidence: {
      terminalHandle: params.from,
      paneKey: 'pane_1',
      launchToken: 'fixture'
    }
  } as RpcContext
}

afterEach(() => {
  vi.restoreAllMocks()
})
describe('Studio worker model gate', () => {
  it('requires a supported secondary checkout and host permission, never a guessed path', async () => {
    const { runtime } = localContext()
    expect(await supportsWorkerModelEvidence(runtime, worktree)).toBe(tree.path)
    expect(await supportsWorkerModelEvidence(runtime, `path:${tree.path}`)).toBeNull()
    expect(await supportsWorkerModelEvidence(runtime, `${worktree}-other`)).toBeNull()
    vi.spyOn(runtime, 'showManagedWorktree').mockResolvedValueOnce({
      ...tree,
      isMainWorktree: true
    })
    expect(await supportsWorkerModelEvidence(runtime, worktree)).toBeNull()
    vi.spyOn(runtime, 'getStructuredAgentSessionCreateSupport').mockRejectedValueOnce(
      new Error('lost')
    )
    expect(await supportsWorkerModelEvidence(runtime, worktree)).toBeNull()
    vi.spyOn(runtime, 'getClientSettings').mockReturnValueOnce({
      ...settings,
      experimentalStructuredNativeChat: false
    } as never)
    expect(await supportsWorkerModelEvidence(runtime, worktree)).toBeNull()
  })
  it('rejects evidence downgrades for connected Studio runs while preserving legacy workers', () => {
    const normal = { ...params, requireModelEvidence: undefined }
    expect(() => guardStudioPlacement(normal, run, 'terminal')).not.toThrow()
    vi.spyOn(harnessControl, 'hasStudioSession').mockReturnValue(true)
    expect(() => guardStudioPlacement(normal, run, 'terminal')).toThrow('Studio requires')
    expect(() => guardStudioPlacement(params, run, 'terminal')).toThrow('Studio requires')
    expect(() => guardStudioPlacement({ ...params, on: 'remote' }, run, 'structured')).toThrow(
      'Studio requires'
    )
    expect(() => guardStudioPlacement({ ...params, agent: 'claude' }, run, 'structured')).toThrow(
      'Studio requires'
    )
  })
  it.each([
    {},
    { codex: '--dangerously-bypass-approvals-and-sandbox' },
    { codex: '--ask-for-approval never' }
  ])(
    'rejects implicit and explicit approval bypass before and after approval: %j',
    async (agentDefaultArgs) => {
      const ctx = localContext()
      vi.spyOn(ctx.runtime, 'getClientSettings').mockReturnValue({
        ...settings,
        agentDefaultArgs
      } as never)
      const consume = vi.spyOn(harnessControl, 'consumeStudioStart').mockReturnValue(true)
      expect(await supportsWorkerModelEvidence(ctx.runtime, worktree)).toBeNull()
      expect(() => consumeStudioApproval(params, run, 'structured', tree, ctx)).toThrow()
      expect(consume).not.toHaveBeenCalled()
    }
  )
  it('revalidates authority and the runtime target before consuming the exact native lease', () => {
    const ctx = localContext()
    const consume = vi
      .spyOn(harnessControl, 'consumeStudioStart')
      .mockReturnValueOnce(true)
      .mockReturnValue(false)
    const start = (context: RpcContext, target = tree) =>
      consumeStudioApproval(params, run, 'structured', target, context)
    expect(() => start({ ...ctx, authenticatedLocalSocket: undefined })).toThrow()
    expect(() => start({ ...ctx, orchestrationCompatibilityEvidence: undefined })).toThrow()
    expect(() => start(ctx, { ...tree, isBare: true })).toThrow()
    vi.spyOn(ctx.runtime, 'verifyOrchestrationCompatibilityCaller').mockReturnValueOnce(null)
    expect(() => start(ctx)).toThrow()
    expect(consume).not.toHaveBeenCalled()
    expect(() => start(ctx)).not.toThrow()
    expect(consume).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: params.task,
        path: tree.path,
        run: run.id,
        generation: 1,
        worktree,
        model: params.model
      })
    )
    expect(() => start(ctx)).toThrow()
  })
})
