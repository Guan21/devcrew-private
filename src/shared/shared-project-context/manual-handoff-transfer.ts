import { SHARED_CONTEXT_V1_MAX_BYTES } from './context-v1'
import {
  confirmManualContextExportPreview,
  type ManualContextExportPreview
} from './manual-export-preview'
import { readManualContextHandoff, type ManualHandoffReadResult } from './manual-handoff-receiver'

type ConfirmationFailure = Extract<ManualContextExportPreview, { ok: false }>
type IntegrityFailure = {
  ok: false
  reason: 'oversized' | 'integrity_unavailable'
}
type HandoffPin = Readonly<{ sha256: string }>

async function hashHandoff(
  bytes: Uint8Array<ArrayBuffer>
): Promise<(HandoffPin & { ok: true }) | IntegrityFailure> {
  if (bytes.byteLength > SHARED_CONTEXT_V1_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }
  try {
    const value = await globalThis.crypto.subtle.digest('SHA-256', bytes)
    const sha256 = Array.from(new Uint8Array(value), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('')
    return { ok: true, sha256 }
  } catch {
    return { ok: false, reason: 'integrity_unavailable' }
  }
}

/**
 * Prepare reviewed JSON for a manual handoff with a separately conveyed SHA-256.
 * The digest attests byte equality only. It grants no authority and does not identify the sender.
 */
export async function prepareManualContextHandoffTransfer(
  reviewed: Parameters<typeof confirmManualContextExportPreview>[0],
  selection: unknown,
  candidate: unknown,
  impactSession?: Parameters<typeof confirmManualContextExportPreview>[4],
  readNow: () => number = Date.now
): Promise<
  | { ok: true; json: string; pin: HandoffPin }
  | ConfirmationFailure
  | IntegrityFailure
  | { ok: false; reason: 'not_handoff' }
> {
  const snapshot = { json: reviewed.json, selectionGeneration: reviewed.selectionGeneration }
  if (snapshot.json.length > SHARED_CONTEXT_V1_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }
  const hash = await hashHandoff(new TextEncoder().encode(snapshot.json))
  if (!hash.ok) {
    return hash
  }
  const confirmed = confirmManualContextExportPreview(
    snapshot,
    selection,
    candidate,
    readNow(),
    impactSession
  )
  if (!confirmed.ok) {
    return confirmed
  }
  if (confirmed.document.kind !== 'handoff') {
    return { ok: false, reason: 'not_handoff' }
  }
  return { ok: true, json: confirmed.json, pin: { sha256: hash.sha256 } }
}

/** Require the pin received independently of the file, then enforce the recipient's current scope. */
export async function readPinnedManualContextHandoff(
  bytes: Uint8Array,
  expected: Parameters<typeof readManualContextHandoff>[1],
  pin: HandoffPin,
  readNow: () => number = Date.now
): Promise<
  ManualHandoffReadResult | IntegrityFailure | { ok: false; reason: 'integrity_mismatch' }
> {
  const sha256 = pin.sha256
  if (!/^[a-f0-9]{64}$/.test(sha256)) {
    return { ok: false, reason: 'integrity_mismatch' }
  }
  if (bytes.byteLength > SHARED_CONTEXT_V1_MAX_BYTES) {
    return { ok: false, reason: 'oversized' }
  }
  // Hash and parse the same immutable copy even if the caller reuses its buffer.
  const snapshot = new Uint8Array(bytes)
  const hash = await hashHandoff(snapshot)
  if (!hash.ok) {
    return hash
  }
  if (sha256 !== hash.sha256) {
    return { ok: false, reason: 'integrity_mismatch' }
  }
  let json: string
  try {
    json = new TextDecoder('utf-8', { fatal: true }).decode(snapshot)
  } catch {
    return { ok: false, reason: 'invalid_json' }
  }
  return readManualContextHandoff(json, expected, readNow())
}
