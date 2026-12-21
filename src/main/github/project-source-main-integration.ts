import { randomUUID } from 'node:crypto'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import type { SelectedGitHubPrProjection } from '../../shared/github/selected-pr-graphql-projection'
import type { ElectronSourceOriginOptions } from './project-source-electron-origin'
import type { SourceOperationResult } from './project-source-grant-registry'
import type { MainProjectSourceCatalog } from './project-source-main-catalog'
import type { MainCredentialEvidenceProvider } from './project-source-main-credential'
import {
  MainRegisteredSelectedPrRepository,
  type RegistrationResult
} from './project-source-main-repository-registration'
import { MainNativeGitHubTransport } from './project-source-native-transport'
import { MainPersonalProjectSourceAuthority } from './project-source-personal-authority'
import { confirmProjectSourceRegistration } from './project-source-registration-consent'
import {
  MainProjectSourceAdmission,
  type MainSourceOperationAdmission
} from './project-source-main-admission'
import { refreshMainSelectedPr } from './project-source-main-selected-refresh'
import type { MainSelectedPrFactPacket } from './project-source-main-pr-evidence-delivery'

type Options = Readonly<{
  enabled?: boolean
  approvedWebContents?: WebContents
  catalog: Pick<MainProjectSourceCatalog, 'readCatalog' | 'readSelection' | 'isCurrentWorktree'> &
    Partial<Pick<MainProjectSourceCatalog, 'subscribe'>>
  credential: Pick<MainCredentialEvidenceProvider, 'current' | 'principal' | 'subscribeRevocation'>
  origin: Omit<ElectronSourceOriginOptions, 'currentPrincipal' | 'revokeWebContents'>
  runner: ConstructorParameters<typeof MainNativeGitHubTransport>[0]['runner']
  executeRaw?: ConstructorParameters<typeof MainNativeGitHubTransport>[0]['executeRaw']
  composition?: MainSourceOperationAdmission
}>

/** Main-only composition. Bootstrap/selection mutation wiring and live providers remain gated. */
export class MainProjectSourceIntegration {
  private readonly authority: MainPersonalProjectSourceAuthority
  private readonly transport: MainNativeGitHubTransport
  private readonly admission: MainProjectSourceAdmission
  private readonly incarnation = randomUUID()
  private readonly unsubscribe: (() => void)[] = []
  private pending = new AbortController()
  private epoch = 1
  private registering = false
  private refreshing = false
  private disposed = false

  constructor(private readonly options: Options) {
    this.authority = new MainPersonalProjectSourceAuthority(
      { ...options.origin, currentPrincipal: () => options.credential.current() },
      () => this.revoke()
    )
    this.transport = new MainNativeGitHubTransport({
      enabled: options.enabled,
      principal: options.credential.principal,
      runner: options.runner,
      executeRaw: options.executeRaw
    })
    this.admission = new MainProjectSourceAdmission(
      options.enabled === true,
      options.composition,
      () => this.revoke()
    )
    try {
      this.subscribe(
        (listener) => options.catalog.subscribe?.(listener),
        () => this.revoke()
      )
      this.subscribe(
        (listener) => options.credential.subscribeRevocation(listener),
        () => {
          this.revoke()
          this.transport.retireAll()
        }
      )
    } catch {
      this.dispose()
    }
  }

  private subscribe(subscribe: (listener: () => void) => unknown, retire: () => void): void {
    let installing = true
    let interrupted = false
    const unsubscribe = subscribe(() => {
      if (installing) {
        interrupted = true
      }
      retire()
    })
    installing = false
    if (typeof unsubscribe !== 'function') {
      throw new Error('SOURCE_UNAVAILABLE')
    }
    this.unsubscribe.push(unsubscribe as () => void)
    if (interrupted) {
      throw new Error('SOURCE_UNAVAILABLE')
    }
  }

  /** All Main selection/mutation/profile changes must arrive here before state publication. */
  revoke(): void {
    this.epoch += 1
    this.pending.abort()
    this.pending = new AbortController()
    this.activeRegistration?.retireAll()
    this.activeRegistration = null
    this.authority.retireAll()
  }

  private fence(event: IpcMainInvokeEvent) {
    if (this.disposed || this.options.enabled !== true || !this.options.catalog.subscribe) {
      return null
    }
    if (!this.options.approvedWebContents || event.sender !== this.options.approvedWebContents) {
      this.revoke()
      return null
    }
    const document = this.authority.attest(event)
    const selected = this.options.catalog.readSelection()
    if (!document || !selected || selected.selectionRevision < 1) {
      this.revoke()
      return null
    }
    const epoch = this.epoch
    const snapshot = JSON.stringify([document, selected, this.options.catalog.readCatalog()])
    const isCurrent = (): boolean => {
      if (this.disposed || this.epoch !== epoch || !this.admission.ready()) {
        return false
      }
      try {
        const latest = this.authority.attest(event)
        const current = this.options.catalog.readSelection()
        if (
          latest &&
          current &&
          JSON.stringify([latest, current, this.options.catalog.readCatalog()]) === snapshot &&
          this.epoch === epoch
        ) {
          return true
        }
      } catch {
        /* Missing authoritative state must retire, never revive. */
      }
      this.revoke()
      return false
    }
    return {
      document,
      selectionRevision: selected.selectionRevision,
      projectId: selected.projectId,
      workspaceId: selected.workspaceId,
      epoch,
      isCurrent
    }
  }

  async register(event: IpcMainInvokeEvent): Promise<RegistrationResult> {
    if (this.registering || this.refreshing) {
      return 'denied'
    }
    this.registering = true
    try {
      if (this.options.enabled !== true || this.disposed || !this.admission.ready()) {
        return 'denied'
      }
      this.revoke()
      const fence = this.fence(event)
      if (!fence) {
        return 'denied'
      }
      const signal = this.pending.signal
      // B4a validates the real catalog before presenting any registration prompt.
      const request = new MainRegisteredSelectedPrRepository({
        readCatalog: () => this.options.catalog.readCatalog(),
        readSelection: () => this.options.catalog.readSelection(),
        readPrincipal: () => this.options.credential.current(),
        isCurrentWorktree: (selection) => this.options.catalog.isCurrentWorktree(selection),
        verifyRepository: async (repository, registrationSignal) => {
          if (!fence.isCurrent() || !this.admission.ready()) {
            return null
          }
          const accepted = await confirmProjectSourceRegistration(
            event,
            fence.projectId,
            repository,
            fence.isCurrent,
            AbortSignal.any([signal, registrationSignal])
          )
          if (!accepted || !fence.isCurrent() || !this.admission.ready()) {
            return null
          }
          const result = await this.transport.register({
            ...fence,
            operation: 'repositoryRegistration',
            repository,
            bindingRevision: fence.epoch,
            grantRevision: fence.epoch,
            sessionIncarnation: this.incarnation,
            actionId: randomUUID(),
            expiresAtMs: Date.now() + 15_000,
            signal: AbortSignal.any([signal, registrationSignal])
          })
          return fence.isCurrent() && result.status === 'registered' ? result.identity : null
        }
      })
      const abort = (): void => request.retireAll()
      signal.addEventListener('abort', abort, { once: true })
      try {
        const result = await request.registerSelected()
        if (!fence.isCurrent()) {
          return 'stale'
        }
        if (result !== 'registered') {
          return result
        }
        const binding = request.currentBinding()
        if (!binding || !this.authority.selectTrusted(event, binding, signal)) {
          return 'denied'
        }
        // Document attestation may synchronously retire this very request.
        if (signal.aborted || !fence.isCurrent()) {
          return 'stale'
        }
        // Adopt only the validated B4a object; no identity is reconstructed from selectors.
        this.activeRegistration = request
        return 'registered'
      } finally {
        signal.removeEventListener('abort', abort)
        if (this.activeRegistration !== request) {
          request.retireAll()
        }
      }
    } catch {
      this.revoke()
      return 'unavailable'
    } finally {
      this.registering = false
    }
  }

  private activeRegistration: MainRegisteredSelectedPrRepository | null = null

  /** Main-pinned HEAD is an expected result constraint, never proof of authorization. */
  async refresh(
    event: IpcMainInvokeEvent,
    headSha: string,
    deliver: (result: Extract<SelectedGitHubPrProjection, { status: 'ready' }>) => void
  ): Promise<SourceOperationResult | { status: 'unavailable' }> {
    const result = await this.refreshSelected(
      event,
      (packet) => deliver({ status: 'ready', snapshot: packet.snapshot }),
      headSha
    )
    return result.status === 'delivered' || result.status === 'denied'
      ? { status: result.status }
      : { status: 'unavailable' }
  }

  /** No Renderer HEAD or fact sender is accepted by operation IPC. */
  async refreshSelected(
    event: IpcMainInvokeEvent,
    send?: (packet: MainSelectedPrFactPacket) => void,
    expectedHead?: string
  ) {
    if (this.refreshing || this.registering) {
      return { status: 'denied' as const }
    }
    this.refreshing = true
    try {
      const fence = this.fence(event)
      const binding = this.activeRegistration?.currentBinding()
      if (!send || !fence || !binding || !this.admission.ready()) {
        return { status: 'denied' as const }
      }
      if (
        !this.authority.selectTrusted(event, binding, this.pending.signal) ||
        !fence.isCurrent()
      ) {
        return { status: 'denied' as const }
      }
      return await refreshMainSelectedPr({
        event,
        authority: this.authority,
        transport: this.transport,
        admission: this.admission,
        selectionRevision: fence.selectionRevision,
        signal: this.pending.signal,
        expectedHead,
        isCurrent: () =>
          fence.isCurrent() &&
          JSON.stringify(this.activeRegistration?.currentBinding()) === JSON.stringify(binding),
        send
      })
    } catch {
      this.revoke()
      return { status: 'unavailable' as const }
    } finally {
      this.refreshing = false
    }
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.revoke()
    this.admission.dispose()
    this.transport.retireAll()
    this.authority.dispose()
    for (const unsubscribe of this.unsubscribe.splice(0)) {
      try {
        unsubscribe()
      } catch {
        // One failed cleanup must not retain the remaining authority listeners.
      }
    }
  }
}
