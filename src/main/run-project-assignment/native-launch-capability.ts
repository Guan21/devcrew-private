import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import type { OrchestrationCompatibilityTerminalAuthority } from '../runtime/runtime-terminal-contracts'
import { NativeLaunchCapabilityExpiry } from './native-launch-capability-expiry'
import { validateProjectResourceAuthorization } from './project-resource-authorization'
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
  private readonly reserve?: ProjectResourceAuthorizationSource['reserve']
  private preparing = false
  private readonly expiry = new NativeLaunchCapabilityExpiry()
  private unsubscribe?: () => void
  constructor(
    private readonly runtimeId: string,
    source?: ProjectResourceAuthorizationSource | ProjectResourceAuthorizationResolver,
    private readonly now: () => number = () => performance.now(),
    private readonly expired: () => void = () => {}
  ) {
    try {
      this.resolve = typeof source === 'function' ? source : source?.resolve.bind(source)
      if (source && typeof source !== 'function') {
        this.reserve = source.reserve?.bind(source)
        this.unsubscribe = source.subscribe(() => this.invalidate())
      }
    } catch {
      this.resolve = undefined
      this.invalidate()
    }
  }
  private time(): number {
    try {
      const value = this.now()
      if (!Number.isFinite(value) || value < this.lastTime) {
        throw new Error('Invalid monotonic clock')
      }
      this.lastTime = value
      return value
    } catch (error) {
      this.retireAndNotify()
      throw error
    }
  }
  private lease(
    request: ProjectResourceAuthorizationRequest,
    value: ProjectResourceAuthorization | null | undefined
  ): ProjectResourceAuthorization | null {
    if (this.disposed || !this.resolve) {
      return null
    }
    if (!value) {
      return null
    }
    return validateProjectResourceAuthorization(request, value, () => this.time())
  }
  private current(entry: Pending): boolean {
    if (entry.generation !== this.generation || this.time() >= entry.lease.expiresAt) {
      return false
    }
    const lease = this.lease(entry.request, this.resolve?.(entry.request))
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
    if (this.disposed || !this.resolve || this.preparing) {
      return null
    }
    this.preparing = true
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
      const token = Object.freeze(Object.create(null)) as object
      const lease = this.lease(copy, this.reserve ? this.reserve(copy, token) : this.resolve(copy))
      if (!lease || generation !== this.generation || launchRevision !== this.launchRevision) {
        return null
      }
      this.pending.set(token, { request: copy, lease, generation, launchRevision })
      this.scheduleExpiry()
      return this.pending.has(token) ? token : null
    } catch {
      return null
    } finally {
      this.preparing = false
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
    if (this.bindings.get(terminal.ptyId) === entry) {
      this.bindings.delete(terminal.ptyId)
    }
    return null
  }
  discard(token: unknown): void {
    this.pending.delete(token as object)
    this.scheduleExpiry()
  }
  invalidate(ptyId?: string): void {
    this.launchRevision++
    this.pending.clear()
    if (ptyId !== undefined) {
      this.bindings.delete(ptyId)
      this.scheduleExpiry()
      return
    }
    this.generation++
    this.bindings.clear()
    this.scheduleExpiry()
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
  private scheduleExpiry(): void {
    const entries = [...this.pending.values(), ...this.bindings.values()]
    this.expiry.reset(
      entries.map((entry) => entry.lease.expiresAt),
      () => this.time(),
      () => {
        const before = this.pending.size + this.bindings.size
        this.prune()
        if (this.pending.size + this.bindings.size < before) {
          this.notifyInvalidation()
        }
        this.scheduleExpiry()
      },
      () => this.retireAndNotify()
    )
  }
  private retireAndNotify(): void {
    this.invalidate()
    this.notifyInvalidation()
  }
  private notifyInvalidation(): void {
    try {
      this.expired()
    } catch {
      // A notification failure cannot restore retired authority.
    }
  }
}
