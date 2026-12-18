import { randomUUID } from 'node:crypto'
import { assignmentDisplay, isAssignmentId } from './assignment-request'
import type { SessionProjectProof } from './session-native-execution-contracts'
import type { SessionProjectRoot } from './session-project-root'

type Catalog = {
  projects: readonly { id: string; displayName: string; sourceRepoIds: readonly string[] }[]
  setups: readonly {
    id: string
    projectId: string
    repoId: string
    hostId: string
    path: string
    setupState: string
    connectionId?: string | null
    executionHostId?: string | null
    runtimeOwnerEnvironmentId?: string
  }[]
  repos: readonly {
    id: string
    path: string
    connectionId?: string | null
    executionHostId?: string | null
  }[]
}
export type SessionProjectWorkspace = Readonly<{
  id: string
  path: string
  repoId: string
  instanceId: string
  hostId: string
  projectId: string
  setupId: string
}>
type Dependencies = {
  enabled(): boolean
  session(): object | null
  catalog(): Catalog
  workspace(id: string): SessionProjectWorkspace | null
  subscribe(listener: () => void): () => void
  acquireRoot(path: string): SessionProjectRoot | null
  confirm(detail: string): Promise<boolean>
  now?: () => number
}
type Active = {
  proof: SessionProjectProof
  session: object
  root: SessionProjectRoot
  fingerprint: string
}

// Scope authorization is new Main-held authority, never a persisted catalog ownership claim.
export class SessionProjectSource {
  private readonly listeners = new Set<() => void>()
  private readonly unsubscribe: () => void
  private readonly now: () => number
  private readonly sessionId = randomUUID()
  private active: Active | null = null
  private epoch = 0
  private disposed = false
  private timer: ReturnType<typeof setTimeout> | undefined
  private lastTime = -Infinity

  constructor(private readonly d: Dependencies) {
    this.now = d.now ?? (() => performance.now())
    this.unsubscribe = d.subscribe(() => this.revoke())
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  revoke(): void {
    this.epoch++
    const old = this.active
    this.active = null
    clearTimeout(this.timer)
    this.timer = undefined
    try {
      old?.root.close()
    } finally {
      for (const listener of this.listeners) {
        try {
          listener()
        } catch {
          this.disposed = true
        }
      }
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    try {
      this.unsubscribe()
    } finally {
      this.revoke()
      this.listeners.clear()
    }
  }

  private time(): number {
    const value = this.now()
    if (!Number.isFinite(value) || value < this.lastTime) {
      throw new Error('Invalid session clock')
    }
    this.lastTime = value
    return value
  }

  private inspect(projectId: string, workspaceId: string) {
    if (!isAssignmentId(projectId) || !isAssignmentId(workspaceId)) {
      return null
    }
    if (this.disposed || !this.d.enabled()) {
      return null
    }
    const session = this.d.session()
    if (!session) {
      return null
    }
    const catalog = this.d.catalog()
    const projects = catalog.projects.filter((entry) => entry.id === projectId)
    const setups = catalog.setups.filter((entry) => entry.projectId === projectId)
    if (projects.length !== 1 || setups.length !== 1) {
      return null
    }
    const project = projects[0]!,
      setup = setups[0]!
    const repos = catalog.repos.filter((entry) => entry.id === setup.repoId)
    const workspace = this.d.workspace(workspaceId)
    if (repos.length !== 1 || !workspace || !workspace.instanceId) {
      return null
    }
    const repo = repos[0]!
    if (
      setup.hostId !== 'local' ||
      setup.setupState !== 'ready' ||
      setup.connectionId != null ||
      setup.runtimeOwnerEnvironmentId != null ||
      (setup.executionHostId != null && setup.executionHostId !== 'local') ||
      repo.connectionId != null ||
      (repo.executionHostId != null && repo.executionHostId !== 'local') ||
      project.sourceRepoIds.length !== 1 ||
      project.sourceRepoIds[0] !== repo.id ||
      setup.path !== repo.path ||
      workspace.id !== workspaceId ||
      workspace.repoId !== repo.id ||
      workspace.hostId !== 'local' ||
      workspace.projectId !== projectId ||
      workspace.setupId !== setup.id
    ) {
      return null
    }
    return {
      session,
      workspace,
      project,
      fingerprint: JSON.stringify([project, setup, repo, workspace])
    }
  }

  async authorize(projectId: string, workspaceId: string): Promise<boolean> {
    this.revoke()
    const epoch = this.epoch
    let root: SessionProjectRoot | null = null
    let retained = false
    try {
      const candidate = this.inspect(projectId, workspaceId)
      if (!candidate) {
        return false
      }
      root = this.d.acquireRoot(candidate.workspace.path)
      if (!root?.current()) {
        return false
      }
      const issuedAt = this.time()
      // Main confirmation explicitly creates this limited scope; catalog only selected it.
      const accepted = await this.d.confirm(
        [
          'Authorize one local Run and one Codex Task attempt in this isolated session.',
          `Project: ${assignmentDisplay(candidate.project.displayName)} (${projectId})`,
          `Workspace: ${workspaceId}`,
          `Physical root: ${root.canonicalPath}`,
          `Native resource: ${root.identity}`,
          'Scope: launch origin and the exact observed Task turn; no success or account identity claim.',
          'Expires 60 seconds after confirmation. No restart recovery or production Source access.'
        ].join('\n')
      )
      const current = this.inspect(projectId, workspaceId)
      if (
        !accepted ||
        this.epoch !== epoch ||
        !current ||
        current.session !== candidate.session ||
        current.fingerprint !== candidate.fingerprint ||
        !root.current() ||
        this.time() - issuedAt >= 60_000
      ) {
        return false
      }
      const expiresAt = this.time() + 60_000
      const proof = Object.freeze({
        projectId,
        workspaceId,
        canonicalRoot: root.canonicalPath,
        grantId: randomUUID(),
        ownershipEpoch: randomUUID(),
        sessionId: this.sessionId,
        expiresAt
      })
      this.active = { proof, root, session: current.session, fingerprint: current.fingerprint }
      this.timer = setTimeout(() => this.revoke(), 60_000)
      this.timer.unref?.()
      retained = true
      return true
    } catch {
      this.revoke()
      return false
    } finally {
      if (!retained) {
        root?.close()
      }
    }
  }

  current(workspaceId: string): SessionProjectProof | null {
    const active = this.active
    if (!active) {
      return null
    }
    try {
      const candidate = this.inspect(active.proof.projectId, active.proof.workspaceId)
      if (
        !candidate ||
        candidate.session !== active.session ||
        candidate.fingerprint !== active.fingerprint ||
        this.time() >= active.proof.expiresAt ||
        !active.root.current()
      ) {
        this.revoke()
        return null
      }
      return workspaceId === active.proof.workspaceId ? active.proof : null
    } catch {
      this.revoke()
      return null
    }
  }
}
