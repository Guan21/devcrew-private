import { win32 } from 'node:path'
import {
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessImageSnapshot,
  type WindowsProcessIdentityRow
} from '../windows/windows-process-table'
import type { SessionNativeOperation } from './session-native-operation-contracts'
import {
  normalizeSessionNativeRoot,
  subscribeSessionNativeSpawnConfiguration,
  type SessionNativeSpawnConfiguration
} from './session-native-spawn-origin'

type ImageSnapshot =
  | { status: 'available'; pid: number; creationTimeMs: number; imagePath: string }
  | { status: 'unavailable'; reason: string }
type Dependencies = {
  isCurrent(): boolean
  now?(): number
  readIdentities?(): Promise<WindowsProcessIdentityRow[]>
  readImage?(pid: number, creationTimeMs: number): Promise<ImageSnapshot>
}
type Snapshot = Readonly<{
  decision: 'DENY'
  reason: string
  actualChild: 'UNVERIFIABLE'
  adoptedHome: 'UNVERIFIABLE'
  login: 'UNVERIFIABLE'
  prepareRequests: 'UNVERIFIABLE'
  zeroExtraCost: 'UNVERIFIABLE'
  configuration: SessionNativeSpawnConfiguration | null
  processSnapshot: Readonly<{ pid: number; creationTimeMs: number; imagePath: string }> | null
  observedAt: number | null
}>

// Explicit construction opts into observation only; production installs no collector or issuer.
export function createSessionNativeChildEvidence(op: SessionNativeOperation, d: Dependencies) {
  const now = d.now ?? (() => performance.now())
  const proof = op.proof,
    document = op.document
  const proofKey = () =>
    JSON.stringify([
      op.proof.projectId,
      op.proof.workspaceId,
      op.proof.canonicalRoot,
      op.proof.grantId,
      op.proof.ownershipEpoch,
      op.proof.sessionId,
      op.proof.expiresAt
    ])
  const rolesKey = () => JSON.stringify(op.roles)
  const originalProofKey = proofKey(),
    originalRolesKey = rolesKey()
  const deadline = proof.expiresAt
  let capture = op.capture
  let capturedIdentity: string | undefined
  let configuration: SessionNativeSpawnConfiguration | null = null
  let processSnapshot: Snapshot['processSnapshot'] = null
  let observedAt: number | null = null
  let retired: string | undefined,
    sequence = 0,
    lastTime = -Infinity
  let reason = 'CONFIGURATION_UNAVAILABLE'
  function snapshot(why = reason): Snapshot {
    return Object.freeze({
      decision: 'DENY',
      reason: why,
      actualChild: 'UNVERIFIABLE',
      adoptedHome: 'UNVERIFIABLE',
      login: 'UNVERIFIABLE',
      prepareRequests: 'UNVERIFIABLE',
      zeroExtraCost: 'UNVERIFIABLE',
      configuration,
      processSnapshot,
      observedAt
    })
  }
  function retire(why: string) {
    if (!retired) {
      retired = why
      sequence++
      configuration = null
      processSnapshot = null
      observedAt = null
      stop()
      op.abort.signal.removeEventListener('abort', onAbort)
    }
    return retired
  }
  function current(includeCapture = false): boolean {
    if (retired) {
      return false
    }
    try {
      const time = now()
      if (!Number.isFinite(time) || time < lastTime) {
        retire('CLOCK_UNVERIFIABLE')
      } else if (time >= deadline) {
        retire('GRANT_EXPIRED')
      } else if (op.abort.signal.aborted) {
        retire('REVOKED')
      } else if (
        op.proof !== proof ||
        op.document !== document ||
        proofKey() !== originalProofKey ||
        rolesKey() !== originalRolesKey ||
        !d.isCurrent()
      ) {
        retire('BINDING_CHANGED')
      } else if (includeCapture) {
        capture ??= op.capture
        if (!capture || op.capture !== capture || !capture.checkCapturedCurrent()) {
          retire('BINDING_CHANGED')
        }
      }
      lastTime = time
    } catch {
      retire('BINDING_CHANGED')
    }
    return !retired
  }
  const stop = subscribeSessionNativeSpawnConfiguration(op.roles.agent.terminalHandle, (event) => {
    if (
      !current() ||
      !event.origin.nativeWindows ||
      event.origin.workspaceId !== proof.workspaceId ||
      normalizeSessionNativeRoot(event.origin.cwd) !==
        normalizeSessionNativeRoot(proof.canonicalRoot)
    ) {
      return
    }
    if (configuration) {
      retire('CONFIGURATION_REPLAY')
    } else {
      configuration = event
      reason = 'CHILD_CONTINUITY_UNVERIFIABLE'
    }
  })
  function onAbort() {
    retire('REVOKED')
  }
  op.abort.signal.addEventListener('abort', onAbort, { once: true })
  if (op.abort.signal.aborted) {
    onAbort()
  }

  function boundConfiguration(): boolean {
    if (!current(true) || !configuration) {
      return false
    }
    const saved = capture!.identities().agent
    const event = configuration
    if (
      !saved ||
      saved.terminalHandle !== event.terminalHandle ||
      saved.origin.pid !== event.origin.pid ||
      saved.origin.ptyId !== event.origin.ptyId ||
      saved.origin.incarnationId !== event.origin.incarnationId ||
      saved.origin.workspaceId !== event.origin.workspaceId ||
      normalizeSessionNativeRoot(saved.origin.cwd) !==
        normalizeSessionNativeRoot(event.origin.cwd) ||
      !saved.origin.nativeWindows ||
      saved.authority.hostScope.kind !== 'local'
    ) {
      retire('CONFIGURATION_MISMATCH')
      return false
    }
    const key = JSON.stringify(saved)
    capturedIdentity ??= key
    if (key !== capturedIdentity) {
      retire('BINDING_CHANGED')
      return false
    }
    return true
  }
  function read(operation: SessionNativeOperation): Snapshot {
    if (operation !== op) {
      return Object.freeze({
        ...snapshot('OPERATION_MISMATCH'),
        configuration: null,
        processSnapshot: null,
        observedAt: null
      })
    }
    if (configuration) {
      boundConfiguration()
    } else {
      current(Boolean(capture || op.capture))
    }
    return snapshot(retired ?? reason)
  }
  return {
    read,
    async refresh(operation: SessionNativeOperation): Promise<Snapshot> {
      if (operation !== op) {
        return read(operation)
      }
      processSnapshot = null
      observedAt = null
      if (!boundConfiguration()) {
        return snapshot(retired ?? reason)
      }
      const generation = ++sequence
      const pendingCurrent = () => current(true) && generation === sequence && boundConfiguration()
      try {
        const rows = await (d.readIdentities ?? readWindowsProcessIdentityTableFresh)()
        if (!pendingCurrent()) {
          return snapshot(retired ?? 'SUPERSEDED')
        }
        const shellPid = configuration!.origin.pid
        const candidates = rows.filter(
          (row) =>
            row.pid !== shellPid &&
            row.name.toLowerCase() === 'codex.exe' &&
            descendsFrom(row, shellPid, rows)
        )
        if (candidates.length !== 1) {
          return snapshot('PROCESS_CANDIDATE_UNVERIFIABLE')
        }
        const candidate = candidates[0]
        const image = await (d.readImage ?? readWindowsProcessImageSnapshot)(
          candidate.pid,
          candidate.creationTimeMs!
        )
        if (!pendingCurrent()) {
          return snapshot(retired ?? 'SUPERSEDED')
        }
        if (
          image.status !== 'available' ||
          image.pid !== candidate.pid ||
          image.creationTimeMs !== candidate.creationTimeMs ||
          !win32.isAbsolute(image.imagePath) ||
          win32.basename(image.imagePath).toLowerCase() !== 'codex.exe'
        ) {
          return snapshot('PROCESS_IMAGE_UNVERIFIABLE')
        }
        processSnapshot = Object.freeze({
          pid: image.pid,
          creationTimeMs: image.creationTimeMs,
          imagePath: image.imagePath
        })
        if (!pendingCurrent()) {
          return snapshot(retired ?? 'SUPERSEDED')
        }
        observedAt = lastTime
        return snapshot('CHILD_CONTINUITY_UNVERIFIABLE')
      } catch {
        if (!pendingCurrent()) {
          return snapshot(retired ?? 'SUPERSEDED')
        }
        return snapshot('PROCESS_QUERY_UNVERIFIABLE')
      }
    },
    dispose() {
      retire('DISPOSED')
    }
  }
}

function descendsFrom(
  child: WindowsProcessIdentityRow,
  rootPid: number,
  rows: WindowsProcessIdentityRow[]
): boolean {
  const visited = new Set<number>()
  let row = child
  while (!visited.has(row.pid)) {
    visited.add(row.pid)
    if (!Number.isFinite(row.creationTimeMs) || row.creationTimeMs! <= 0) {
      return false
    }
    const parents = rows.filter((parent) => parent.pid === row.ppid)
    if (parents.length !== 1) {
      return false
    }
    const parent = parents[0]
    if (
      !Number.isFinite(parent.creationTimeMs) ||
      parent.creationTimeMs! <= 0 ||
      parent.creationTimeMs! > row.creationTimeMs!
    ) {
      return false
    }
    if (parent.pid === rootPid) {
      return true
    }
    row = parent
  }
  return false
}
