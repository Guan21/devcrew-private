import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'

// Main-private lease contract; no production issuer is installed by default.
export type ProjectResourceAuthorizationRequest = Readonly<{
  projectId: string
  worktreeId: string
  root: string
  cwd: string
  realm: string
  hostId: string
}>

export type ProjectResourceAuthorization = Readonly<{
  projectId: string
  worktreeId: string
  canonicalRoot: string
  resourceId: string
  realm: string
  hostId: string
  ownershipEpoch: string
  // Deadline on the gate's injected monotonic clock, never a wall-clock timestamp.
  expiresAt: number
}>

export type ProjectResourceAuthorizationResolver = (
  request: ProjectResourceAuthorizationRequest
) => ProjectResourceAuthorization | null

export type ProjectResourceAuthorizationSource = Readonly<{
  resolveLaunchRequest?: (
    worktreeId: string,
    cwd: string | undefined
  ) => ProjectResourceAuthorizationRequest | null
  resolve: ProjectResourceAuthorizationResolver
  // Observation only without reserve; this does not authorize a controlled native launch.
  // Source atomically spends one confirmation for intent across all gates, even on failure.
  reserve?: (
    request: ProjectResourceAuthorizationRequest,
    intent: object
  ) => ProjectResourceAuthorization | null
  subscribe: (invalidate: () => void) => () => void
}>

export function validateProjectResourceAuthorization(
  request: ProjectResourceAuthorizationRequest,
  value: ProjectResourceAuthorization,
  clock: () => number
): ProjectResourceAuthorization | null {
  const copy = Object.freeze({
    projectId: value.projectId,
    worktreeId: value.worktreeId,
    canonicalRoot: value.canonicalRoot,
    resourceId: value.resourceId,
    realm: value.realm,
    hostId: value.hostId,
    ownershipEpoch: value.ownershipEpoch,
    expiresAt: value.expiresAt
  })
  const now = clock()
  if (
    !Object.entries(copy).every(
      ([key, field]) =>
        key === 'expiresAt' || (typeof field === 'string' && field.trim().length > 0)
    ) ||
    copy.projectId !== request.projectId ||
    copy.worktreeId !== request.worktreeId ||
    copy.realm !== 'native' ||
    copy.hostId !== 'local' ||
    !Number.isFinite(copy.expiresAt) ||
    copy.expiresAt <= now ||
    copy.expiresAt - now > 60_000 ||
    !isAbsolute(copy.canonicalRoot)
  ) {
    return null
  }
  const root = realpathSync.native(request.root)
  if (root !== copy.canonicalRoot || realpathSync.native(request.cwd) !== root) {
    return null
  }
  const stat = statSync(root, { bigint: true })
  return stat.isDirectory() && `${stat.dev}:${stat.ino}` === copy.resourceId ? copy : null
}
