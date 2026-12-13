// @vitest-environment happy-dom
import { EventEmitter } from 'node:events'
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent, IpcRenderer } from 'electron'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  exportApprovedManualContextHandoffFile,
  importSelectedManualContextHandoffFile
} from '../../../../main/manual-context-handoff-file'
import { registerOfflineContextHandoffIpc } from '../../../../main/manual-context-handoff-ipc'
import { openOfflineTeamProjectJournal } from '../../../../main/offline-team-project-journal'
import { startOfflineTeamProjectSessionHost } from '../../../../main/offline-team-project-session-host'
import { createOfflineContextHandoffApi } from '../../../../preload/manual-context-handoff-api'
import { DEVELOPMENT_EVENT_VERSION } from '../../../../shared/development-event-schema'
import { buildManualContextExportPreview } from '../../../../shared/shared-project-context/manual-export-preview'
import { createOfflineProjectContextApproval } from '../../../../main/offline-project-context-approval'
import {
  applyActivityGraphUpdate,
  createActivityGraph
} from '../../../../shared/activity-graph/activity-graph-reducer'
import { projectDevelopmentEventToGraphUpdates } from '../../../../shared/activity-graph/development-event-to-activity-graph'
import type { OfflineProjectMapSnapshot } from '../../../../shared/shared-project-context/manual-handoff-ipc'
import type {
  ProjectStateSnapshot,
  ProjectTaskState
} from '../../../../shared/project-state/project-state'
import { OfflineProjectMapPage } from './OfflineProjectMapPage'
import { ProjectMapPage } from './ProjectMapPage'

vi.mock('@/i18n/i18n', () => ({ translate: (_key: string, fallback: string) => fallback }))
vi.mock('react-i18next', () => ({ useTranslation: () => ({}) }))
vi.mock('../project-pulse/ImpactReviewDelivery', () => ({ ImpactReviewDelivery: () => null }))
vi.mock('../project-pulse/ImpactReviewPanel', () => ({ ImpactReviewPanel: () => null }))
vi.mock('electron', () => ({
  app: { isPackaged: true },
  BrowserWindow: { fromWebContents: (contents: { owner: unknown }) => contents.owner }
}))
afterEach(cleanup)

function snapshotFor(projectId: string): ProjectStateSnapshot {
  return {
    projectId,
    tasks: ['task-b', 'task-a'].map((taskId): ProjectTaskState => ({
      projectId,
      taskId,
      taskNodeId: taskId,
      lifecycle: 'unknown',
      runs: [],
      changedFiles: [],
      testResults: { passed: 0, failed: 0, skipped: 0 },
      reviews: { requested: 0, completed: 0 },
      observedSignals: { failedTest: false, failedRun: false, reviewRequested: false },
      evidenceRefs: [],
      lastObservedAt: ''
    })),
    summary: {
      total: 2,
      unknown: 2,
      started: 0,
      completed: 0,
      withRequestedReviews: 0,
      withFailedTests: 0,
      withFailedRuns: 0
    }
  }
}

const now = () => Date.parse('2026-11-20T08:00:00.000Z')

function handoff() {
  const selection = {
    projectId: 'project-a',
    taskId: 'task-a',
    kind: 'handoff' as const,
    targetProvider: 'codex' as const,
    selectionGeneration: 1
  }
  const candidate = {
    ...selection,
    contextId: 'handoff-a',
    revision: 1,
    generatedAt: '2026-11-20T07:00:00.000Z',
    expiresAt: '2026-11-21T07:00:00.000Z',
    source: { provider: 'claude-code', runId: 'run-a' },
    content: {
      goal: 'Review changed login behavior',
      completedClaims: [],
      decisions: [],
      relevantFiles: [],
      evidenceRefs: [],
      risks: [],
      remainingWork: [],
      nextAction: 'Review the diff'
    }
  }
  const preview = buildManualContextExportPreview(selection, candidate, now())
  if (!preview.ok) {
    throw new Error(preview.reason)
  }
  return { selection, candidate, preview }
}

describe('Project Map handoff export', () => {
  it('displays the exact reviewed bytes and saves only after an explicit action', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'context-handoff-panel-'))
    try {
      const path = join(directory, 'handoff.json')
      const { selection, candidate, preview } = handoff()
      const save = vi.fn((reviewed: { json: string; selectionGeneration: number }) =>
        exportApprovedManualContextHandoffFile(
          reviewed,
          () => ({ path, selection, candidate, impactSession: undefined }),
          now
        )
      )
      const binding = { preview, save }
      const { container, rerender } = render(
        <ProjectMapPage contextHandoffExport={binding} snapshot={snapshotFor('another-project')} />
      )
      expect(container.querySelector('pre')).toBeNull()
      rerender(
        <ProjectMapPage contextHandoffExport={binding} snapshot={snapshotFor('project-a')} />
      )
      expect(container.querySelector('pre')).toBeNull()

      fireEvent.click(screen.getByRole('button', { name: /^task-a/ }))
      expect(save).not.toHaveBeenCalled()
      expect(container.querySelector('pre')?.textContent).toBe(preview.json)
      fireEvent.click(screen.getByText('Review task handoff'))
      fireEvent.click(screen.getByRole('button', { name: 'Save handoff file' }))
      expect(save).toHaveBeenCalledWith({ json: preview.json, selectionGeneration: 1 })
      expect((await screen.findByRole('status')).querySelector('code')?.textContent).toMatch(
        /^[0-9a-f]{64}$/
      )
      expect(await readFile(path, 'utf8')).toBe(preview.json)

      fireEvent.click(screen.getByRole('button', { name: /^task-b/ }))
      expect(screen.queryByRole('status')).toBeNull()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('reviews a digest-verified file for the selected task without changing Map state', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'context-handoff-import-'))
    try {
      const path = join(directory, 'handoff.json')
      const { preview, selection, candidate } = handoff()
      const saved = await exportApprovedManualContextHandoffFile(
        preview,
        () => ({ path, selection, candidate, impactSession: undefined }),
        now
      )
      if (!saved.ok) {
        throw new Error(saved.reason)
      }
      const expected = {
        ...selection,
        contextId: candidate.contextId,
        revision: candidate.revision
      }
      const open = vi.fn((pin: { sha256: string }) =>
        importSelectedManualContextHandoffFile(path, expected, pin, now)
      )
      const recipient = { expected, generation: 1 }
      const api = { recipient: vi.fn(async () => ({ ok: true as const, recipient })), open }
      const snapshot = snapshotFor('project-a')
      const { container } = render(
        <ProjectMapPage contextHandoffImportApi={api} snapshot={snapshot} />
      )

      expect(screen.queryByText('Open task handoff')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /^task-a/ }))
      expect(api.recipient).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: 'Prepare handoff import' }))
      expect(api.recipient).toHaveBeenCalledWith({ projectId: 'project-a', taskId: 'task-a' })
      fireEvent.click(await screen.findByText('Open task handoff'))
      const chooser = screen.getByRole('button', { name: 'Choose handoff file' })
      expect((chooser as HTMLButtonElement).disabled).toBe(true)
      expect(open).not.toHaveBeenCalled()
      fireEvent.change(screen.getByLabelText('SHA-256 received separately from the file'), {
        target: { value: saved.pin.sha256.toUpperCase() }
      })
      fireEvent.click(chooser)
      expect(open).toHaveBeenCalledWith(saved.pin, recipient)
      expect((await screen.findByRole('status')).textContent).toContain('manual and unverified')
      expect(JSON.parse(container.querySelector('pre')?.textContent ?? '')).toEqual(
        preview.document
      )
      expect(snapshot.tasks[1]?.lifecycle).toBe('unknown')

      await writeFile(path, preview.json.replace('Review changed login behavior', 'Other goal'))
      fireEvent.click(chooser)
      expect((await screen.findByRole('alert')).textContent).toContain('could not be verified')
      expect(container.querySelector('pre')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: /^task-b/ }))
      expect(screen.queryByRole('alert')).toBeNull()
      expect(screen.queryByText('Open task handoff')).toBeNull()
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('requests the selected handoff only on demand and discards a late reply for another task', async () => {
    const { preview, selection } = handoff()
    const request = Promise.withResolvers<typeof preview>()
    const api = {
      preview: vi.fn(() => request.promise),
      save: vi.fn()
    }
    const { container } = render(
      <ProjectMapPage contextHandoffPreviewApi={api} snapshot={snapshotFor('project-a')} />
    )
    fireEvent.click(screen.getByRole('button', { name: /^task-a/ }))
    expect(api.preview).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Prepare task handoff' }))
    expect(api.preview).toHaveBeenCalledWith({
      projectId: selection.projectId,
      taskId: selection.taskId
    })
    fireEvent.click(screen.getByRole('button', { name: /^task-b/ }))
    await act(async () => request.resolve(preview))
    expect(container.querySelector('pre')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^task-a/ }))
    expect(container.querySelector('pre')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Prepare task handoff' }))
    await screen.findByText('Review task handoff')
    expect(container.querySelector('pre')?.textContent).toBe(preview.json)
    expect(api.save).not.toHaveBeenCalled()
  })

  it('shows evidence-backed offline overlap for the selected task and removes it on retirement', async () => {
    const projectId = 'project-a'
    let graph = createActivityGraph()
    for (const taskId of ['task-a', 'task-b', 'task-c']) {
      const update = projectDevelopmentEventToGraphUpdates({
        version: 1,
        eventId: `file-changed-${taskId}`,
        eventType: 'file.changed',
        occurredAt: '2026-11-20T07:00:00Z',
        projectId,
        taskId,
        actor: { type: 'human', id: 'owner' },
        source: 'approved-offline-test',
        payload: {
          path: taskId === 'task-c' ? 'src/other.ts' : 'src/login.ts',
          changeType: 'modified'
        }
      })
      if (!update) {
        throw new Error('Expected file-change observation')
      }
      graph = applyActivityGraphUpdate(graph, update)
    }
    const { approval } = createOfflineProjectContextApproval({ graph, projectId })
    const pending = Promise.withResolvers<OfflineProjectMapSnapshot | null>()
    let retire: (() => void) | undefined
    const removeRetirement = vi.fn()
    const api = {
      loadMap: vi.fn(() => pending.promise),
      onRetired: vi.fn((listener: () => void) => {
        retire = listener
        return removeRetirement
      }),
      preview: vi.fn(),
      save: vi.fn(),
      recipient: vi.fn(),
      open: vi.fn()
    }
    const { unmount } = render(
      <OfflineProjectMapPage repositoryId="repo" projectId="project-a" api={api} />
    )
    expect(screen.queryByRole('button', { name: 'Prepare task handoff' })).toBeNull()
    expect(api.loadMap).toHaveBeenCalledExactlyOnceWith('project-a')
    await act(async () => pending.resolve(approval.readMap?.() ?? null))
    expect(screen.getByRole('button', { name: 'Prepare task handoff' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Prepare handoff import' })).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: 'Overlap candidates' })).getByText('src/login.ts')
    ).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /^task-c/ }))
    expect(screen.queryByRole('heading', { name: 'Change Impact' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^task-b/ }))
    expect(screen.getByRole('heading', { name: 'Change Impact' })).toBeTruthy()
    await act(async () => retire?.())
    expect(screen.queryByRole('heading', { name: 'Change Impact' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Prepare task handoff' })).toBeNull()
    expect(screen.queryByRole('button', { name: /^task-a/ })).toBeNull()
    unmount()
    expect(removeRetirement).toHaveBeenCalledOnce()
  })
})

it.each(['journal', 'loopback'])(
  'renders the authorized Team %s in the desktop Map and clears it when membership retires',
  async (transport) => {
    const directory = await mkdtemp(join(tmpdir(), 'offline-team-map-window-'))
    const journal = openOfflineTeamProjectJournal(join(directory, 'events.db'))
    const projectId = 'team-project'
    const url = 'file:///devcrew/index.html'
    const renderer = new EventEmitter()
    const contents = Object.assign(new EventEmitter(), {
      id: 1,
      session: {},
      isDestroyed: () => false,
      isLoadingMainFrame: () => false,
      mainFrame: { url, processId: 1, routingId: 1, isDestroyed: () => false },
      send: (name: string, ...args: unknown[]) => renderer.emit(name, {}, ...args)
    })
    const window = Object.assign(new EventEmitter(), {
      id: 1,
      isDestroyed: () => false,
      webContents: contents
    }) as unknown as BrowserWindow
    Object.assign(contents, { owner: window })
    const ipc = {
      handle: vi.fn<IpcMain['handle']>(),
      removeHandler: vi.fn<IpcMain['removeHandler']>()
    }
    const author = { actorId: 'alice', clientId: 'a' }
    const viewer = { actorId: 'bob', clientId: 'b' }
    journal.setMembership(projectId, author, 'publish')
    journal.setMembership(projectId, viewer, 'read')
    const writer = journal.connectMember(projectId, author)!
    const reader = journal.connectMember(projectId, viewer)!
    const host = transport === 'loopback' ? await startOfflineTeamProjectSessionHost(journal) : null
    const approval = host
      ? host.issue(projectId, viewer)!.mapApproval
      : {
          readExportSelection: () => null,
          readImportSelection: () => null,
          subscribeInvalidation: () => () => {},
          watchTeamMap: reader.subscribeMap
        }
    const dispose = registerOfflineContextHandoffIpc(ipc, {
      window,
      dialog: { showSaveDialog: vi.fn(), showOpenDialog: vi.fn() },
      approval: {
        expectedDocumentUrl: url,
        currentAppProfile: () => 'personal',
        ...approval
      }
    })
    try {
      const [channel, handle] = ipc.handle.mock.calls[0]!
      const mainEvent = {
        sender: contents,
        senderFrame: contents.mainFrame
      } as unknown as IpcMainInvokeEvent
      const api = createOfflineContextHandoffApi({
        invoke: async (name, ...args) => {
          expect(name).toBe(channel)
          return handle(mainEvent, ...args)
        },
        on: renderer.on.bind(renderer) as IpcRenderer['on'],
        removeListener: renderer.removeListener.bind(renderer) as IpcRenderer['removeListener']
      })
      render(<OfflineProjectMapPage projectId={projectId} api={api} />)
      expect(await screen.findByText(/No task observations/)).toBeTruthy()
      expect(
        writer.publish(projectId, {
          version: DEVELOPMENT_EVENT_VERSION,
          eventId: 'start',
          eventType: 'task.started',
          occurredAt: '2026-11-21T00:00:00Z',
          projectId,
          taskId: 'team-task',
          actor: { type: 'human', id: 'alice' },
          source: 'test-client',
          payload: {}
        })
      ).toMatchObject({ status: 'accepted' })
      expect(await screen.findByRole('button', { name: /^team-task/ })).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Prepare task handoff' })).toBeNull()
      await act(async () => {
        journal.setMembership(projectId, viewer, 'revoked')
      })
      await screen.findByText(/No authorized project-state source/)
      expect(screen.queryByRole('button', { name: /^team-task/ })).toBeNull()
    } finally {
      cleanup()
      dispose?.()
      await host?.close()
      journal.close()
      await rm(directory, { recursive: true, force: true })
    }
  }
)
