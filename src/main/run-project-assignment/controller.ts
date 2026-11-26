import { randomUUID } from 'node:crypto'
import type { IpcMainInvokeEvent } from 'electron'
import type { RunAssignmentOptions, RunAssignmentView } from '../../shared/run-project-assignment'
import type { Dependencies, Selection } from './assignment-controller-contracts'
function args(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    Object.keys(value).some((key) => !keys.includes(key))
  ) {
    throw new Error('Assignment unavailable')
  }
  return value as Record<string, unknown>
}
function id(value: unknown): value is string {
  return (
    typeof value === 'string' && /^[^\p{Cc}\p{Cf}]{1,256}$/u.test(value) && value.trim() === value
  )
}
const display = (value: string): string =>
  value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').slice(0, 256)

export class RunAssignmentController {
  private disposed = false
  private readonly cleanups: (() => void)[] = []
  private epoch = 0
  private ready = false
  private selection: Selection | null = null
  private selectionGeneration = 0
  private readonly sessionId = randomUUID()
  private readonly confirmed = new Map<
    string,
    { revision: number; runIdentity: string; runIncarnation: string }
  >()
  private readonly session: Electron.Session
  private readonly contents: Electron.WebContents
  private frame: Electron.WebFrameMain | null = null
  private readonly unsubscribe: () => void
  private readonly now: () => number

  constructor(private readonly d: Dependencies) {
    this.now = d.now ?? Date.now
    const contents = d.window.webContents
    this.contents = contents
    this.session = contents.session
    const retire = (): void => {
      this.epoch++
      this.selection = null
      this.ready = false
      this.frame = null
      this.confirmed.clear()
    }
    contents.on('did-start-navigation', retire)
    contents.on('render-process-gone', retire)
    contents.on('destroyed', retire)
    contents.on('did-fail-load', retire)
    this.cleanups.push(() => {
      contents.removeListener('did-start-navigation', retire)
      contents.removeListener('render-process-gone', retire)
      contents.removeListener('destroyed', retire)
      contents.removeListener('did-fail-load', retire)
    })
    const loaded = (): void => {
      retire()
      if (
        !this.disposed &&
        !d.window.isDestroyed() &&
        !contents.isDestroyed() &&
        contents.getURL() === d.exactURL
      ) {
        this.frame = contents.mainFrame
        this.ready = true
      }
    }
    contents.on('did-finish-load', loaded)
    this.cleanups.push(() => contents.removeListener('did-finish-load', loaded))
    this.unsubscribe = d.subscribeCatalog(() => {
      this.epoch++
      this.selection = null
      this.confirmed.clear()
    })
    const destroyed = (): void => this.dispose()
    contents.once('destroyed', destroyed)
    this.cleanups.push(() => contents.removeListener('destroyed', destroyed))
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.epoch++
    this.selection = null
    this.ready = false
    this.frame = null
    this.confirmed.clear()
    this.unsubscribe()
    for (const cleanup of this.cleanups.splice(0)) {
      cleanup()
    }
  }

  private authorize(event: IpcMainInvokeEvent): void {
    if (this.disposed || this.d.window.isDestroyed()) {
      throw new Error('Assignment unavailable')
    }
    const wc = this.contents
    if (
      this.disposed ||
      !this.d.enabled() ||
      !this.ready ||
      this.d.window.isDestroyed() ||
      wc.isDestroyed() ||
      event.sender !== wc ||
      event.senderFrame !== this.frame ||
      this.frame !== wc.mainFrame ||
      wc.session !== this.session ||
      wc.getURL() !== this.d.exactURL ||
      this.frame?.url !== this.d.exactURL
    ) {
      throw new Error('Assignment unavailable')
    }
  }

  options(event: IpcMainInvokeEvent): RunAssignmentOptions {
    if (!this.d.enabled()) {
      return { enabled: false, profile: this.d.profile, runs: [], projects: [] }
    }
    this.authorize(event)
    return {
      enabled: true,
      profile: this.d.profile,
      runs: this.d
        .listRunIds()
        .slice(0, 100)
        .filter((runId) => this.d.inspectRun(runId) !== null)
        .map((runId) => ({ id: runId })),
      projects: this.d
        .projects()
        .slice(0, 100)
        .map((p) => ({ id: p.id, label: display(p.label) }))
    }
  }

  private view(runId: string): RunAssignmentView {
    const state = this.d.ledger.state(runId)
    const confirmed = this.confirmed.get(runId)
    const currentIdentity = this.d.inspectRun(runId)
    if (
      confirmed &&
      (confirmed.revision !== state?.revision ||
        confirmed.runIdentity !== currentIdentity ||
        confirmed.runIncarnation !== state?.runIncarnation)
    ) {
      this.confirmed.delete(runId)
    }
    const project = state?.currentProjectId
      ? this.d.projects().find((p) => p.id === state.currentProjectId)
      : undefined
    return {
      runId,
      projectId: state?.currentProjectId ?? null,
      projectLabel: project ? display(project.label) : null,
      revision: state?.revision ?? 0,
      status: state?.currentProjectId
        ? project && this.confirmed.has(runId)
          ? 'user_declared'
          : 'needs_reconfirmation'
        : !state || !state.historyKnown
          ? 'needs_reconfirmation'
          : state.everAssociated
            ? 'revoked'
            : 'unassigned',
      provenance: 'user_declared',
      trustedExecution: 'unavailable',
      executionIdentity: this.d.executionIdentity?.(runId) ?? {
        availability: 'unavailable',
        reason: 'missing_native_admission'
      }
    }
  }

  select(
    event: IpcMainInvokeEvent,
    value: unknown
  ): { selectionId: string; view: RunAssignmentView } {
    this.authorize(event)
    const a = args(value, ['runId', 'projectId'])
    if (!id(a.runId) || (a.projectId !== null && !id(a.projectId))) {
      throw new Error('Assignment unavailable')
    }
    const runIdentity = this.d.inspectRun(a.runId)
    const state = this.d.ledger.state(a.runId)
    if (
      !runIdentity ||
      !state ||
      (a.projectId !== null && !this.d.projects().some((p) => p.id === a.projectId))
    ) {
      throw new Error('Assignment unavailable')
    }
    this.selectionGeneration++
    this.selection = {
      id: randomUUID(),
      runId: a.runId,
      projectId: a.projectId,
      revision: state.revision,
      epoch: this.epoch,
      runIdentity,
      runIncarnation: state.runIncarnation,
      expires: this.now() + 60_000
    }
    return { selectionId: this.selection.id, view: this.view(a.runId) }
  }

  async mutate(
    event: IpcMainInvokeEvent,
    value: unknown
  ): Promise<{ status: 'committed' | 'cancelled'; view: RunAssignmentView }> {
    this.authorize(event)
    const a = args(value, ['selectionId', 'action'])
    const s = this.selection
    if (
      !s ||
      a.selectionId !== s.id ||
      typeof a.action !== 'string' ||
      !['assign', 'revoke', 'clear_history'].includes(a.action)
    ) {
      throw new Error('Assignment unavailable')
    }
    this.selection = null
    const generation = this.selectionGeneration
    const check = (): void => {
      this.authorize(event)
      if (
        generation !== this.selectionGeneration ||
        s.epoch !== this.epoch ||
        this.now() >= s.expires ||
        this.d.inspectRun(s.runId) !== s.runIdentity ||
        this.d.ledger.state(s.runId)?.revision !== s.revision ||
        this.d.ledger.state(s.runId)?.runIncarnation !== s.runIncarnation ||
        (s.projectId !== null && !this.d.projects().some((p) => p.id === s.projectId))
      ) {
        throw new Error('Assignment unavailable')
      }
    }
    check()
    const state = this.d.ledger.state(s.runId)
    if (a.action === 'assign' && s.projectId === null) {
      throw new Error('Assignment unavailable')
    }
    if (
      a.action === 'revoke' &&
      (!state?.currentProjectId || (s.projectId !== null && s.projectId !== state.currentProjectId))
    ) {
      throw new Error('Assignment unavailable')
    }
    if (a.action !== 'assign' || !state || state.everAssociated || !state.historyKnown) {
      const detail = `Run: ${display(s.runId)}\nCurrent Project: ${display(state?.currentProjectId ?? 'none')}\nRequested Project: ${display(s.projectId ?? 'none')}\nAction: ${String(a.action)}\nOrganizational declaration only. Trusted Execution unavailable.`
      if (!(await this.d.confirm(detail))) {
        check()
        return { status: 'cancelled', view: this.view(s.runId) }
      }
      check()
    }
    if (a.action === 'clear_history') {
      this.d.ledger.clearHistory(s.runId, s.revision, s.runIncarnation)
      this.confirmed.delete(s.runId)
    } else {
      const issuedAt = this.now()
      this.d.ledger.append({
        requestId: s.id,
        runId: s.runId,
        projectId: a.action === 'assign' ? s.projectId! : state!.currentProjectId!,
        action: a.action as 'assign' | 'revoke',
        applicationSessionId: this.sessionId,
        expectedRevision: s.revision,
        expectedRunIncarnation: s.runIncarnation,
        issuedAt: new Date(issuedAt).toISOString(),
        expiresAt: new Date(issuedAt + 60_000).toISOString()
      })
      if (a.action === 'assign') {
        this.confirmed.set(s.runId, {
          revision: s.revision + 1,
          runIdentity: s.runIdentity,
          runIncarnation: s.runIncarnation
        })
      } else {
        this.confirmed.delete(s.runId)
      }
    }
    return { status: 'committed', view: this.view(s.runId) }
  }
}
