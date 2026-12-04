import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../shared/agent-status-types'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import type { RuntimePtyWorktreeRecord } from './runtime-terminal-state-records'
import { OrcaRuntimeService } from './orca-runtime'
import { attachSessionNativeExecution } from '../run-project-assignment/session-native-execution'
import { hasSessionNativeHookEvidence } from '../run-project-assignment/session-native-turn-evidence'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))
const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
  vi.useRealTimers()
})

async function fixture(strict = true, native = true) {
  const rows: AgentStatusIpcPayload[] = []
  const runtime = new OrcaRuntimeService(null, undefined, { getAgentStatusSnapshot: () => rows })
  const internals = runtime as unknown as {
    resolveTerminalWorkspaceLaunchScope(selector: string): Promise<unknown>
    ptysById: Map<string, RuntimePtyWorktreeRecord>
    getAgentPromptActivity(handle: string, ptyId: string): AgentPromptActivity
    getFreshExplicitAgentStatusForHandle(handle: string): { status: string } | null
    registerAgentPromptRequest(
      pty: string,
      generation: number,
      request: string,
      working: number,
      started: number | null
    ): void
    recordAgentPromptLifecycleState(pty: string, status: 'working'): void
  }
  vi.spyOn(internals, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: 'workspace',
    path: '/repo',
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  runtime.setPtyController({
    spawn: async () => ({ id: 'pty', incarnationId: 'incarnation' }),
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  const terminal = await runtime.createTerminal('id:workspace', {
    tabId: 'tab',
    leafId: '11111111-1111-4111-8111-111111111111',
    launchAgent: 'codex'
  })
  const pty = internals.ptysById.get('pty')!
  pty.launchToken = 'current-launch-token'
  pty.launchIncarnationId = pty.incarnationId
  // Controlled native launch preconditions; this test does not execute a real Agent.
  pty.isWsl = false
  pty.wslDistro = null
  if (strict) {
    const registry = attachSessionNativeExecution(runtime, {
      source: { current: () => null, subscribe: () => () => {} }
    })
    if (native) {
      vi.spyOn(registry, 'requiresHookEvidence').mockImplementation(
        (handle, requestId) =>
          handle === terminal.handle && (!requestId || requestId === 'exact-request')
      )
    }
    disposers.push(() => registry.dispose())
  }
  const baseline = internals.getAgentPromptActivity(terminal.handle, 'pty')
  const binding = runtime.getTerminalPromptRequestBinding(terminal.handle)
  internals.registerAgentPromptRequest(
    'pty',
    binding.generation,
    'exact-request',
    baseline.workingSequence,
    baseline.explicitWorkingStartedAt
  )
  const prompt = {
    requestId: 'exact-request',
    stages: ['input_accepted' as const],
    provider: 'codex' as const,
    observation: 'supported' as const,
    processIncarnation: binding.processIncarnation,
    generation: binding.generation,
    baselineWorkingSequence: baseline.workingSequence,
    baselineExplicitWorkingStartedAt: baseline.explicitWorkingStartedAt
  }
  const hook = (overrides: Partial<AgentStatusIpcPayload> = {}) =>
    rows.push({
      paneKey: pty.paneKey!,
      terminalHandle: terminal.handle,
      launchToken: pty.launchToken!,
      worktreeId: 'workspace',
      connectionId: null,
      state: 'working',
      agentType: 'codex',
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: Date.now(),
      observation: {
        origin: 'hook',
        kind: 'transition',
        boundary: true,
        authorityId: 'test-main',
        incarnation: 1,
        revision: 1,
        observedAt: Date.now()
      },
      ...overrides
    })
  return { runtime, internals, terminal, prompt, hook, pty }
}

describe('isolated native turn provenance', () => {
  it('does not promote raw OSC 9999 output into a private hook receipt', async () => {
    const f = await fixture()
    f.runtime.onPtyData('pty', '\x1b]9999;{"state":"working","agentType":"codex"}\x07', Date.now())
    expect(f.internals.getFreshExplicitAgentStatusForHandle(f.terminal.handle)?.status).toBe(
      'working'
    )
    const observed = await f.runtime.observeTerminalAgentPrompt(f.terminal.handle, f.prompt, 0)
    expect(observed.stages).toEqual(['input_accepted'])
    expect(hasSessionNativeHookEvidence(observed)).toBe(false)
  })
  it('accepts the matching current Main hook snapshot and exact pending request', async () => {
    const f = await fixture()
    f.hook()
    expect({
      agent: f.pty.launchAgent,
      isWsl: f.pty.isWsl,
      connectionId: f.pty.connectionId,
      workspace: f.pty.worktreeId
    }).toEqual({ agent: 'codex', isWsl: false, connectionId: null, workspace: 'workspace' })
    const observed = await f.runtime.observeTerminalAgentPrompt(f.terminal.handle, f.prompt, 0)
    expect(observed.stages).toContain('turn_started')
    expect(hasSessionNativeHookEvidence(observed)).toBe(true)
  })
  it.each([
    { launchToken: 'old-launch-token' },
    { connectionId: 'ssh' },
    { worktreeId: 'foreign' },
    { agentType: 'claude' },
    { paneKey: 'foreign-pane' },
    { providerSessionOnly: true },
    { restoredUnconfirmed: true }
  ])('rejects non-current or non-native hook context %j', async (override) => {
    const f = await fixture()
    f.hook(override)
    const observed = await f.runtime.observeTerminalAgentPrompt(f.terminal.handle, f.prompt, 0)
    expect(hasSessionNativeHookEvidence(observed)).toBe(false)
    expect(observed.stages).toEqual(['input_accepted'])
  })
  it('preserves ordinary OSC status observation outside the isolated feature', async () => {
    const f = await fixture(false)
    f.runtime.onPtyData('pty', '\x1b]9999;{"state":"working","agentType":"codex"}\x07', Date.now())
    expect(
      f.internals.getAgentPromptActivity(f.terminal.handle, 'pty').explicitWorkingStartedAt
    ).not.toBeNull()
  })
  it('preserves ordinary OSC status while an unrelated native registry is attached', async () => {
    const f = await fixture(true, false)
    f.runtime.onPtyData('pty', '\x1b]9999;{"state":"working","agentType":"codex"}\x07', Date.now())
    expect(
      f.internals.getAgentPromptActivity(f.terminal.handle, 'pty').explicitWorkingStartedAt
    ).not.toBeNull()
  })
  it('preserves ordinary lifecycle receipt while an unrelated native registry is attached', async () => {
    const f = await fixture(true, false)
    f.internals.recordAgentPromptLifecycleState('pty', 'working')
    const observed = await f.runtime.observeTerminalAgentPrompt(f.terminal.handle, f.prompt, 0)
    expect(observed.stages).toContain('turn_started')
    expect(hasSessionNativeHookEvidence(observed)).toBe(false)
  })
  it.each(['missing', 'osc', 'snapshot', 'no-boundary'] as const)(
    'rejects %s server provenance',
    async (kind) => {
      const f = await fixture()
      const observation: AgentStatusIpcPayload['observation'] =
        kind === 'missing'
          ? undefined
          : {
              origin: kind === 'osc' ? 'osc' : 'hook',
              kind: kind === 'snapshot' ? 'snapshot' : 'transition',
              ...(kind === 'no-boundary' ? {} : { boundary: true as const }),
              authorityId: 'test-main',
              incarnation: 1,
              revision: 2,
              observedAt: Date.now()
            }
      f.hook({ observation })
      const observed = await f.runtime.observeTerminalAgentPrompt(f.terminal.handle, f.prompt, 0)
      expect(hasSessionNativeHookEvidence(observed)).toBe(false)
    }
  )
})
