import { createMainImpactSnapshotReader } from './github/explicit-impact-snapshot-reader'
import { createOfflineProjectContextApproval } from './offline-project-context-approval'
import { replayOfflineProjectEvents } from './offline-project-event-replay'

type SnapshotPin = Parameters<typeof createMainImpactSnapshotReader>[0]
type ProjectApproval = Omit<Parameters<typeof createOfflineProjectContextApproval>[0], 'graph'>

/** The Main caller authenticates the export and chooses its project, digest, and lifetime. */
export async function loadApprovedOfflineProjectEvents(
  pin: SnapshotPin,
  options: ProjectApproval,
  signal: AbortSignal
): Promise<ReturnType<typeof createOfflineProjectContextApproval>> {
  try {
    const { projectId, handoff, recipient, includeLinkedImpactReview, readNow } = options
    const approvedHandoff = handoff && {
      selection: structuredClone(handoff.selection),
      candidate: structuredClone(handoff.candidate),
      impactSession: handoff.impactSession
    }
    const approvedRecipient = recipient && structuredClone(recipient)
    const read = createMainImpactSnapshotReader(pin)
    const events = await read(signal)
    if (!Array.isArray(events)) {
      throw new Error('Expected an event replay')
    }
    const { graph } = replayOfflineProjectEvents(events, signal, projectId)
    const owner = createOfflineProjectContextApproval({
      projectId,
      graph,
      handoff: approvedHandoff,
      recipient: approvedRecipient,
      includeLinkedImpactReview,
      readNow
    })
    const revoke = () => {
      signal.removeEventListener('abort', revoke)
      owner.revoke()
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', revoke, { once: true })
    return { approval: owner.approval, revoke }
  } catch {
    throw new Error('Approved offline project events are unavailable')
  }
}
