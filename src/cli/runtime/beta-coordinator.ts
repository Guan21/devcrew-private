import { findTransport, type RuntimeMetadata } from '../../shared/runtime-bootstrap'
import type { RuntimeStatus } from '../../shared/runtime-types'
import { sendRequest } from './transport'
import { RuntimeClientError } from './types'

function mismatch(): never {
  throw new RuntimeClientError(
    'harness_runtime_mismatch',
    'The selected runtime does not match this DevCrew Beta CLI. Open a new agent terminal inside the matching Beta installation. Do not copy terminal credentials or change the current Run.'
  )
}

// Check routing before sending terminal evidence. The runtime still authenticates every operation.
export function betaCoordinatorCheck(version: string | null) {
  let first: RuntimeMetadata | undefined
  let pending: Promise<void> | undefined
  return async (metadata: RuntimeMetadata, timeoutMs: number) => {
    const transport = findTransport(metadata, 'unix', 'named-pipe')
    if (!version || !metadata.runtimeId || !transport) {
      mismatch()
    }
    if (first) {
      const original = findTransport(first, 'unix', 'named-pipe')
      if (
        first.runtimeId !== metadata.runtimeId ||
        first.pid !== metadata.pid ||
        first.startedAt !== metadata.startedAt ||
        first.authToken !== metadata.authToken ||
        original?.kind !== transport.kind ||
        original.endpoint !== transport.endpoint
      ) {
        mismatch()
      }
    }
    first ??= metadata
    pending ??= sendRequest<RuntimeStatus>(metadata, 'status.get', undefined, timeoutMs).then(
      (response) => {
        if (
          !response.ok ||
          response._meta?.runtimeId !== metadata.runtimeId ||
          response.result?.runtimeId !== metadata.runtimeId ||
          response.result.appVersion !== version
        ) {
          mismatch()
        }
      }
    )
    return pending
  }
}
