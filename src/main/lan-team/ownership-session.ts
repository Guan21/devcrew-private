import type { LanOwnerCommand, LanOwnershipState } from '../../shared/lan-ownership'
import type { LanRole } from '../../shared/lan-team'
import { supportsOwnership, type PublishResult } from './protocol'

export type OwnershipStore = {
  read: () => LanOwnershipState | undefined
  write: (id: string, input: LanOwnerCommand) => LanOwnershipState | null
}

export function ownershipSession(store: OwnershipStore, notify: () => void) {
  let state = store.read()
  if (!state) {
    throw new Error('Ownership journal unavailable')
  }
  function refresh() {
    if (!state?.assignments.length) {
      return false
    }
    const old = state.revision
    state = store.read()
    return state?.revision !== old
  }
  return {
    refresh,
    view(peer: { role: LanRole | 'host'; protocol?: string }) {
      return peer.role === 'host' || supportsOwnership(peer.protocol ?? '')
        ? { ownership: state }
        : {}
    },
    change(
      peer: { role: LanRole | 'host'; deviceId: string; protocol?: string },
      input: LanOwnerCommand
    ): PublishResult {
      if (!state || peer.role === 'reviewer') {
        return 'denied'
      }
      const { deviceId: id } = peer
      if (peer.role !== 'host') {
        const held = state.assignments.find((row) => row.taskId === input.taskId)
        if (
          !supportsOwnership(peer.protocol ?? '') ||
          (input.deviceId && input.deviceId !== id) ||
          (held && held.deviceId !== id)
        ) {
          return 'denied'
        }
      }
      const next = store.write(id, input)
      if (!next) {
        if (refresh()) {
          notify()
        }
        return 'conflict'
      }
      if (next.revision !== state.revision) {
        state = next
        notify()
      }
      return 'ok'
    }
  }
}
