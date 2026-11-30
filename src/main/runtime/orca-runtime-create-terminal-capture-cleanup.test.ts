import { expect, it, vi } from 'vitest'

const { release, spawn, capture } = vi.hoisted(() => ({
  release: vi.fn(),
  spawn: vi.fn(),
  capture: vi.fn(() => {
    throw new Error('session_native_reservation_mismatch')
  })
}))
vi.mock('./orca-runtime-terminal-create-deduplication', () => ({
  OrcaRuntimeWithTerminalCreateDeduplication: class {}
}))
vi.mock('./orca-runtime-create-terminal-dependencies', () => ({
  resolveTerminalPresentation: () => 'background'
}))
vi.mock('./orca-runtime-create-terminal-desktop', () => ({ createDesktopTerminal: vi.fn() }))
vi.mock('./orca-runtime-agent-teams-launch-plan', () => ({
  buildRuntimeAgentTeamsLaunchPlan: vi.fn()
}))
vi.mock('./orca-runtime-report-pty-spawn-commit', () => ({ createPtySpawnCommitReporter: vi.fn() }))
vi.mock('./orca-runtime-create-terminal-pane-identity', () => ({
  resolveTerminalPaneIdentity: () => ({ tabId: 'tab', leafId: 'leaf', paneKey: 'pane' }),
  claimTerminalPane: () => release
}))
vi.mock('../../shared/corporate-build-profile', () => ({
  resolveAgentLaunchForBuildProfile: vi.fn()
}))
vi.mock('../run-project-assignment/native-run-background-launch', () => ({
  captureNativeBackgroundLaunch: capture
}))
vi.mock('../run-project-assignment/session-native-operation-capture', () => ({
  assertSessionNativeOperationLaunchCurrent: vi.fn()
}))
vi.mock('./runtime-agent-launch-resolution', () => ({ mergeTerminalEnvDeletionKeys: vi.fn() }))
import { OrcaRuntimeWithCreateTerminal } from './orca-runtime-create-terminal'

it('releases the claimed pane once and does not spawn when private capture rejects', async () => {
  const runtime = Object.assign(Object.create(OrcaRuntimeWithCreateTerminal.prototype), {
    ptyController: { spawn },
    getAvailableAuthoritativeWindow: () => null,
    resolveTerminalWorkspaceLaunchScope: async () => ({
      id: 'w',
      connectionId: null,
      path: 'E:\\root'
    }),
    resolveAgentTerminalCreateOptions: async () => ({ preAllocatedHandle: 'reserved' }),
    resolveWorkspaceTerminalStartupCwd: () => undefined
  }) as OrcaRuntimeWithCreateTerminal
  await expect(
    runtime.createTerminal('w', { preAllocatedHandle: 'reserved', presentation: 'background' })
  ).rejects.toThrow('session_native_reservation_mismatch')
  expect(capture).toHaveBeenCalledTimes(1)
  expect(release).toHaveBeenCalledTimes(1)
  expect(spawn).not.toHaveBeenCalled()
})
