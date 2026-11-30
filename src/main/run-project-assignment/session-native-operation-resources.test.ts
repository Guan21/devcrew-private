import { expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { stopSessionNativeOperationResources } from './session-native-operation-resources'

it('requests one exact owned stop and preserves the unverified exit verdict', () => {
  const authority = { terminalHandle: 'h', ptyId: 'p', processIncarnation: 'p:i' }
  const kill = vi.fn(() => true)
  const runtime = {
    getOrchestrationDispatchAuthority: () => authority,
    ptyController: { kill },
    getPtyLivenessVerdict: () => ({ status: 'live' })
  } as unknown as OrcaRuntimeService
  const identities = [{ terminalHandle: 'h', authority, origin: { ptyId: 'p' } }] as never
  const stop = stopSessionNativeOperationResources(runtime, identities, () => true)
  expect(kill).toHaveBeenCalledExactlyOnceWith('p')
  expect(stop).toEqual(['PROCESS_STOP_REQUESTED', 'PROCESS_live'])
})
it('does not touch a replaced process or a successor operation', () => {
  const kill = vi.fn()
  const runtime = {
    getOrchestrationDispatchAuthority: () => ({ processIncarnation: 'new' }),
    ptyController: { kill }
  } as unknown as OrcaRuntimeService
  const identities = [
    { terminalHandle: 'h', authority: { processIncarnation: 'old' }, origin: { ptyId: 'p' } }
  ] as never
  expect(stopSessionNativeOperationResources(runtime, identities, () => true)).toEqual([
    'PROCESS_unverifiable'
  ])
  expect(stopSessionNativeOperationResources(runtime, identities, () => false)).toEqual([
    'PROCESS_unverifiable'
  ])
  expect(kill).not.toHaveBeenCalled()
})

it('does not report a stop request when the provider is unavailable', () => {
  const authority = { terminalHandle: 'h', ptyId: 'p', processIncarnation: 'p:i' }
  const runtime = {
    getOrchestrationDispatchAuthority: () => authority,
    getPtyLivenessVerdict: () => ({ status: 'live' })
  } as unknown as OrcaRuntimeService
  expect(
    stopSessionNativeOperationResources(
      runtime,
      [{ terminalHandle: 'h', authority, origin: { ptyId: 'p' } }] as never,
      () => true
    )
  ).toEqual(['PROCESS_unverifiable'])
})
