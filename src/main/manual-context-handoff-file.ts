import {
  constants,
  linkSync,
  mkdtempSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  rmSync,
  rmdirSync
} from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  NodeFileReadTooLargeError,
  readNodeFileHandleWithinLimit
} from '../shared/node-bounded-file-reader'
import { SHARED_CONTEXT_V1_MAX_BYTES } from '../shared/shared-project-context/context-v1'
import { confirmManualContextExportPreview } from '../shared/shared-project-context/manual-export-preview'
import {
  prepareManualContextHandoffTransfer,
  readPinnedManualContextHandoff
} from '../shared/shared-project-context/manual-handoff-transfer'

type ReviewInput = Parameters<typeof confirmManualContextExportPreview>
type ExportApproval = Readonly<{
  path: string
  selection: ReviewInput[1]
  candidate: ReviewInput[2]
  impactSession: ReviewInput[4]
  validateDestination?: () => boolean
}>
type ImportInput = Parameters<typeof readPinnedManualContextHandoff>

/** The trusted Main caller supplies the current approval and an explicitly selected local path. */
export async function exportApprovedManualContextHandoffFile(
  reviewed: ReviewInput[0],
  readApproval: () => ExportApproval | null,
  readNow: () => number = Date.now
) {
  const approval = readApproval()
  if (!approval || !isAbsolute(approval.path)) {
    return { ok: false, reason: 'approval_unavailable' } as const
  }
  const { path, impactSession } = approval
  const snapshot = { json: reviewed.json, selectionGeneration: reviewed.selectionGeneration }
  const transfer = await prepareManualContextHandoffTransfer(
    snapshot,
    approval.selection,
    approval.candidate,
    impactSession,
    readNow
  )
  if (!transfer.ok) {
    return transfer
  }
  const destinationCurrent = () => approval.validateDestination?.() !== false
  let staging: string | undefined
  try {
    if (!destinationCurrent()) {
      return { ok: false, reason: 'approval_unavailable' } as const
    }
    staging = mkdtempSync(join(dirname(path), '.context-handoff-'))
    const temporary = join(staging, 'handoff.json')
    if (!destinationCurrent()) {
      return { ok: false, reason: 'approval_unavailable' } as const
    }
    const handle = openSync(temporary, 'wx', 0o600)
    try {
      writeFileSync(handle, transfer.json, 'utf8')
      fsyncSync(handle)
    } finally {
      closeSync(handle)
    }

    const current = readApproval()
    if (!current || current.path !== path || current.impactSession !== impactSession) {
      return { ok: false, reason: 'approval_unavailable' } as const
    }
    const confirmed = confirmManualContextExportPreview(
      snapshot,
      current.selection,
      current.candidate,
      readNow(),
      current.impactSession
    )
    if (!confirmed.ok) {
      return confirmed
    }

    // Link synchronously after confirmation so no revocation can interleave before publication.
    if (!destinationCurrent()) {
      return { ok: false, reason: 'approval_unavailable' } as const
    }
    linkSync(temporary, path)
    return { ok: true, pin: transfer.pin } as const
  } catch (error) {
    const reason =
      (error as NodeJS.ErrnoException).code === 'EEXIST' ? 'destination_exists' : 'file_unavailable'
    return { ok: false, reason } as const
  } finally {
    if (staging) {
      try {
        rmSync(join(staging, 'handoff.json'), { force: true })
        rmdirSync(staging)
      } catch {
        /* A failed cleanup must not expose paths or change the publication result. */
      }
    }
  }
}

/** Read selected offline bytes under independently supplied recipient scope and digest. */
export async function importSelectedManualContextHandoffFile(
  path: string,
  expected: ImportInput[1],
  pin: ImportInput[2],
  readNow: () => number = Date.now
) {
  if (!isAbsolute(path)) {
    return { ok: false, reason: 'file_unavailable' } as const
  }
  const scope = { ...expected }
  const digest = { sha256: pin.sha256 }
  try {
    const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    try {
      if (!(await handle.stat()).isFile()) {
        return { ok: false, reason: 'file_unavailable' } as const
      }
      const { buffer } = await readNodeFileHandleWithinLimit(handle, SHARED_CONTEXT_V1_MAX_BYTES)
      return await readPinnedManualContextHandoff(buffer, scope, digest, readNow)
    } finally {
      await handle.close()
    }
  } catch (error) {
    const reason = error instanceof NodeFileReadTooLargeError ? 'oversized' : 'file_unavailable'
    return { ok: false, reason } as const
  }
}
