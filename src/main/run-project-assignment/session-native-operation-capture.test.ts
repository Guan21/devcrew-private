import { afterEach, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  attachSessionNativeExecution,
  captureSessionNativeRunCreation
} from './session-native-execution'
import {
  assertSessionNativeOperationLaunchCurrent,
  captureSessionNativeOperationLaunch,
  reserveSessionNativeOperationCapture
} from './session-native-operation-capture'
import { recordSessionNativeSpawnOrigin } from './session-native-spawn-origin'
import { captureNativeBackgroundLaunch } from './native-run-background-launch'

const disposers: (() => void)[] = []
afterEach(() => {
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
})
function fixture() {
  let current = true
  const proof = {
    projectId: 'p',
    workspaceId: 'w',
    grantId: 'g',
    ownershipEpoch: 'e',
    sessionId: 's',
    expiresAt: performance.now() + 60000,
    canonicalRoot: 'E:\\root'
  }
  const authority = (handle: string) => ({
    runtimeId: 'rt',
    terminalHandle: handle,
    ptyId: handle,
    paneKey: `${handle}-pane`,
    worktreeId: 'w',
    processIncarnation: `${handle}:i`,
    launchTokenHash: handle === 'agent' ? 'hash' : null,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  const ptys = new Map(
    ['coordinator', 'agent'].map((handle) => [
      handle,
      {
        ptyId: handle,
        worktreeId: 'w',
        paneKey: `${handle}-pane`,
        connected: true,
        connectionId: null,
        isWsl: false,
        wslDistro: null,
        incarnationId: 'i',
        launchAgent: handle === 'agent' ? 'codex' : null,
        launchToken: handle === 'agent' ? 'secret' : null,
        launchIncarnationId: 'i'
      }
    ])
  )
  const runtime = {
    runtimeId: 'rt',
    ptysById: ptys,
    getOrchestrationDispatchAuthority: authority,
    getWorkspaceSessionHostIdForWorktree: () => 'local',
    getPtyLivenessVerdict: () => ({ status: 'live' }),
    getOrchestrationDb: () => ({ getRun: () => null })
  } as unknown as OrcaRuntimeService
  disposers.push(
    attachSessionNativeExecution(runtime, {
      source: { current: () => proof, subscribe: () => () => {} }
    }).dispose
  )
  const capture = reserveSessionNativeOperationCapture(runtime, {
    operation: {},
    proof,
    isCurrent: () => current,
    coordinator: { terminalHandle: 'coordinator', paneKey: 'coordinator-pane' },
    agent: { terminalHandle: 'agent', paneKey: 'agent-pane' }
  })
  disposers.push(capture.dispose)
  const launch = (handle = 'coordinator') =>
    captureSessionNativeOperationLaunch(runtime, { id: 'w', connectionId: null }, 'E:\\root', {
      handle,
      paneKey: `${handle}-pane`
    })
  const origin = (handle = 'coordinator', incarnationId = 'i') =>
    recordSessionNativeSpawnOrigin({
      ptyId: handle,
      incarnationId,
      workspaceId: 'w',
      cwd: 'E:\\root',
      nativeWindows: true,
      pid: 123
    })
  const complete = (handle = 'coordinator', overrides = {}) =>
    launch(handle)?.complete(
      { id: handle, incarnationId: 'i', isReattach: false, pid: 123, ...overrides } as never,
      handle,
      false
    )
  return {
    runtime,
    capture,
    launch,
    origin,
    complete,
    ptys,
    replace: () => {
      current = false
    }
  }
}
it('requires reserved result, winning origin and registered authority for both roles', () => {
  const f = fixture()
  expect(f.capture.checkCapturedCurrent()).toBe(true)
  expect(f.capture.captureRunCreation()).toBeNull()
  f.origin()
  f.complete()
  expect(f.capture.identities().coordinator?.origin.pid).toBe(123)
  expect(f.capture.checkCapturedCurrent()).toBe(true)
  expect(f.capture.captureRunCreation()).toBeNull()
  f.origin('agent')
  f.complete('agent')
  expect(f.capture.checkCurrent()).toBe(true)
  expect(f.capture.captureRunCreation()).not.toBeNull()
  expect(f.capture.captureRunCreation()).toBeNull()
  expect(captureSessionNativeRunCreation(f.runtime, 'coordinator')).toBeNull()
})
it('composes session capture when the separate native admission Source is absent', () => {
  const f = fixture()
  const launch = captureNativeBackgroundLaunch(
    f.runtime,
    { id: 'w', connectionId: null },
    'E:\\root',
    {
      handle: 'coordinator',
      paneKey: 'coordinator-pane'
    }
  )
  f.origin()
  launch?.complete(
    { id: 'coordinator', incarnationId: 'i', pid: 123, isReattach: false } as never,
    'coordinator',
    false
  )
  launch?.discard()
  expect(f.capture.identities().coordinator?.origin.pid).toBe(123)
})
it.each([
  { isReattach: true },
  { stablePaneOwner: {} },
  { agentSessionEnsure: { disposition: 'adopted' } },
  { incarnationId: 'other' },
  { pid: 456 }
])('rejects adopted or mismatched result %j', (overrides) => {
  const f = fixture()
  f.origin()
  f.complete('coordinator', overrides)
  expect(f.capture.identities().coordinator).toBeUndefined()
})
it('checks the original operation again immediately before provider spawn', () => {
  const f = fixture()
  const launch = f.launch()
  expect(() => launch?.assertBeforeSpawn({})).not.toThrow()
  expect(() => launch?.assertBeforeSpawn({ command: 'echo task' })).toThrow(
    'session_native_launch_not_empty'
  )
  f.replace()
  expect(() => launch?.assertBeforeSpawn({})).toThrow('session_native_operation_invalid')
})
it('rejects Codex final argv/env without an independent empty-launch validator', () => {
  const f = fixture()
  const launch = f.launch('agent')
  expect(() => launch?.assertBeforeSpawn({ launchAgent: 'codex', command: 'codex' })).toThrow(
    'session_native_launch_not_empty'
  )
})
it('does not capture unrelated handles, absent origin or origins before reservation capture', () => {
  const f = fixture()
  expect(f.launch('other')).toBeNull()
  f.complete()
  expect(f.capture.identities().coordinator).toBeUndefined()
})
it('rejects old completion and discards without changing successor reservations', () => {
  const f = fixture()
  const old = f.launch()
  f.origin()
  f.replace()
  old?.complete(
    { id: 'coordinator', incarnationId: 'i', isReattach: false, pid: 123 } as never,
    'coordinator',
    false
  )
  old?.discard()
  expect(f.capture.identities().coordinator).toBeUndefined()
  expect(f.capture.captureRunCreation()).toBeNull()
})
it('bounds pending origins at eight and rejects an evicted exact tuple', () => {
  const f = fixture()
  const launch = f.launch()
  f.origin()
  for (let i = 0; i < 8; i++) {
    f.origin(`other-${i}`)
  }
  launch?.complete(
    { id: 'coordinator', incarnationId: 'i', isReattach: false, pid: 123 } as never,
    'coordinator',
    false
  )
  expect(f.capture.identities().coordinator).toBeUndefined()
})
it('keeps a deny fence after disposal for new captures and suspended continuations', () => {
  const f = fixture()
  const old = f.launch()
  f.capture.dispose()
  expect(() => assertSessionNativeOperationLaunchCurrent(f.runtime, 'coordinator')).toThrow(
    'session_native_operation_invalid'
  )
  expect(() => f.launch()).toThrow('session_native_operation_invalid')
  expect(() => old?.assertCurrent()).toThrow('session_native_operation_invalid')
  old?.discard()
  f.capture.dispose()
  expect(() => f.launch('agent')).toThrow('session_native_operation_invalid')
})
