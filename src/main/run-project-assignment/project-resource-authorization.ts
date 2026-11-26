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
  subscribe: (invalidate: () => void) => () => void
}>
