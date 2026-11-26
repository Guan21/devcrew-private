import { randomUUID } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime/runtime-terminal-contracts'
import type {
  ProjectResourceAuthorization,
  ProjectResourceAuthorizationRequest,
  ProjectResourceAuthorizationResolver,
  ProjectResourceAuthorizationSource
} from './project-resource-authorization'

type Pending = {
  request: ProjectResourceAuthorizationRequest
  lease: ProjectResourceAuthorization
  generation: number
  launchRevision: number
}
type Binding = Pending & {
  terminalHandle: string
  paneKey: string | null
  signature: string
  fingerprint: string
}
const CAPACITY = 256
const TTL_MS = 60_000
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0

export class NativeLaunchCapabilityGate {
  private readonly pending = new Map<object, Pending>()
  private readonly bindings = new Map<string, Binding>()
  private generation = 0
  private launchRevision = 0
  private lastTime = -Infinity
  private disposed = false
  private readonly resolve?: ProjectResourceAuthorizationResolver
  private unsubscribe?: () => void
  constructor(
    private readonly runtimeId: string,
    source?: ProjectResourceAuthorizationSource | ProjectResourceAuthorizationResolver,
    private readonly now: () => number = () => performance.now()
  ) {
    try {
      this.resolve = typeof source === 'function' ? source : source?.resolve.bind(source)
      if (source && typeof source !== 'function') {
        this.unsubscribe = source.subscribe(() => this.invalidate())
      }
    } catch {
      this.resolve = undefined
      this.invalidate()
    }
  }
  private time(): number {
    const value = this.now()
    if (!Number.isFinite(value) || value < this.lastTime) {
      this.invalidate()
      throw new Error('Invalid monotonic clock')
    }
    this.lastTime = value
    return value
  }
  private lease(request: ProjectResourceAuthorizationRequest): ProjectResourceAuthorization | null {
    if (this.disposed || !this.resolve) {
      return null
    }
    const value = this.resolve(request)
    if (!value) {
      return null
    }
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
    const now = this.time()
    if (
      !Object.entries(copy).every(([key, field]) => key === 'expiresAt' || text(field)) ||
      copy.projectId !== request.projectId ||
      copy.worktreeId !== request.worktreeId ||
      copy.realm !== 'native' ||
      copy.hostId !== 'local' ||
      !Number.isFinite(copy.expiresAt) ||
      copy.expiresAt <= now ||
      copy.expiresAt - now > TTL_MS ||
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
  private current(entry: Pending): boolean {
    if (entry.generation !== this.generation || this.time() >= entry.lease.expiresAt) {
      return false
    }
    const lease = this.lease(entry.request)
    return (
      entry.generation === this.generation &&
      lease !== null &&
      Object.keys(entry.lease).every(
        (key) =>
          entry.lease[key as keyof ProjectResourceAuthorization] ===
          lease[key as keyof ProjectResourceAuthorization]
      )
    )
  }
  prepare(request: ProjectResourceAuthorizationRequest): object | null {
    if (this.disposed || !this.resolve) {
      return null
    }
    try {
      const generation = this.generation
      const launchRevision = this.launchRevision
      const copy = Object.freeze({
        projectId: request.projectId,
        worktreeId: request.worktreeId,
        root: request.root,
        cwd: request.cwd,
        realm: request.realm,
        hostId: request.hostId
      })
      if (
        !text(this.runtimeId) ||
        !Object.values(copy).every(text) ||
        copy.realm !== 'native' ||
        copy.hostId !== 'local' ||
        !isAbsolute(copy.root) ||
        !isAbsolute(copy.cwd)
      ) {
        return null
      }
      this.prune()
      if (this.pending.size >= CAPACITY) {
        return null
      }
      const lease = this.lease(copy)
      if (!lease || generation !== this.generation || launchRevision !== this.launchRevision) {
        return null
      }
      const token = Object.freeze(Object.create(null)) as object
      this.pending.set(token, { request: copy, lease, generation, launchRevision })
      return token
    } catch {
      return null
    }
  }
  private signature(terminal: OrchestrationCompatibilityTerminalAuthority): string | null {
    const fields = [
      terminal.runtimeId,
      terminal.terminalHandle,
      terminal.ptyId,
      terminal.worktreeId,
      terminal.paneKey,
      terminal.processIncarnation,
      terminal.launchTokenHash
    ]
    return fields.every(text) &&
      terminal.runtimeId === this.runtimeId &&
      terminal.hostScope.kind === 'local' &&
      terminal.hostScope.hostId === 'local'
      ? JSON.stringify(fields)
      : null
  }
  consume(
    token: unknown,
    terminal: OrchestrationCompatibilityTerminalAuthority,
    adopted: boolean
  ): boolean {
    const entry = this.pending.get(token as object)
    this.pending.delete(token as object)
    if (!entry) {
      return false
    }
    try {
      const signature = this.signature(terminal)
      if (
        adopted ||
        !signature ||
        terminal.worktreeId !== entry.request.worktreeId ||
        !this.current(entry) ||
        entry.launchRevision !== this.launchRevision
      ) {
        return false
      }
      this.prune()
      if (
        this.bindings.has(terminal.ptyId) ||
        entry.generation !== this.generation ||
        entry.launchRevision !== this.launchRevision ||
        this.time() >= entry.lease.expiresAt
      ) {
        return false
      }
      for (const [ptyId, binding] of this.bindings) {
        if (
          binding.terminalHandle === terminal.terminalHandle ||
          (binding.request.worktreeId === terminal.worktreeId &&
            binding.paneKey === terminal.paneKey)
        ) {
          this.bindings.delete(ptyId)
        }
      }
      if (this.bindings.size >= CAPACITY) {
        return false
      }
      this.bindings.set(terminal.ptyId, {
        ...entry,
        terminalHandle: terminal.terminalHandle,
        paneKey: terminal.paneKey,
        signature,
        fingerprint: randomUUID()
      })
      return true
    } catch {
      return false
    }
  }
  fingerprint(terminal: OrchestrationCompatibilityTerminalAuthority): string | null {
    const entry = this.bindings.get(terminal.ptyId)
    if (!entry) {
      return null
    }
    try {
      if (
        this.signature(terminal) === entry.signature &&
        this.current(entry) &&
        this.bindings.get(terminal.ptyId) === entry
      ) {
        return entry.fingerprint
      }
    } catch {
      // Unavailable ownership is never current authority.
    }
    this.bindings.delete(terminal.ptyId)
    return null
  }
  discard(token: unknown): void {
    this.pending.delete(token as object)
  }
  invalidate(ptyId?: string): void {
    this.launchRevision++
    this.pending.clear()
    if (ptyId !== undefined) {
      this.bindings.delete(ptyId)
      return
    }
    this.generation++
    this.bindings.clear()
  }
  dispose(): void {
    this.disposed = true
    this.invalidate()
    try {
      this.unsubscribe?.()
    } catch {
      // Disposal cannot restore authority even if the source cleanup fails.
    } finally {
      this.unsubscribe = undefined
    }
  }
  private prune(): void {
    const now = this.time()
    for (const [token, entry] of this.pending) {
      if (entry.lease.expiresAt <= now) {
        this.pending.delete(token)
      }
    }
    for (const [ptyId, entry] of this.bindings) {
      if (entry.lease.expiresAt <= now) {
        this.bindings.delete(ptyId)
      }
    }
  }
}
