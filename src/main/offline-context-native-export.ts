import { app, dialog, type BrowserWindow } from 'electron'
import { randomUUID } from 'node:crypto'
import { dirname, join, normalize } from 'node:path'
import { lstat, realpath } from 'node:fs/promises'
import { lstatSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type { Store } from './persistence'
import { getOrcaBuildProfile } from '../shared/corporate-build-profile'
import { resolveProjectExecutionRuntime } from '../shared/project-execution-runtime'
import { verifyProjectSourceWindowDocument } from './github/project-source-window-document'
import { readOfflineContextFile } from './offline-context-file-selection'
import { createOfflineContextExportCandidate } from './offline-context-export-candidate'
import { exportApprovedManualContextHandoffFile } from './manual-context-handoff-file'

type Catalog = Pick<Store, 'getProjects' | 'getProjectHostSetups' | 'getRepos' | 'getSettings'>

export function readLocalContextProject(catalog: Catalog, projectId: string): string | null {
  const projects = catalog.getProjects().filter((entry) => entry.id === projectId)
  if (projects.length !== 1) {
    return null
  }
  const project = projects[0]!
  const setups = catalog.getProjectHostSetups().filter((entry) => entry.projectId === projectId)
  const repos = catalog.getRepos().filter((entry) => project.sourceRepoIds.includes(entry.id))
  if (setups.length !== 1 || repos.length !== 1) {
    return null
  }
  const setup = setups[0]!
  const repo = repos[0]!
  const runtime = resolveProjectExecutionRuntime({
    appPlatform: process.platform,
    projectId,
    projectRuntimePreference: project.localWindowsRuntimePreference,
    globalWindowsRuntimeDefault: catalog.getSettings().localWindowsRuntimeDefault
  })
  if (
    runtime.status !== 'resolved' ||
    !['local-host', 'windows-host'].includes(runtime.runtime.kind) ||
    setup.hostId !== 'local' ||
    (setup.executionHostId != null && setup.executionHostId !== 'local') ||
    setup.connectionId != null ||
    setup.runtimeOwnerEnvironmentId != null ||
    setup.setupState !== 'ready' ||
    setup.repoId !== repo.id ||
    setup.path !== repo.path ||
    (repo.executionHostId != null && repo.executionHostId !== 'local') ||
    repo.connectionId != null ||
    !['git', 'folder'].includes(repo.kind ?? 'git') ||
    /^[\\/]{2}/.test(repo.path)
  ) {
    return null
  }
  return JSON.stringify([project, setup, repo, runtime])
}

const operations = new WeakMap<BrowserWindow, AbortController>()

export function revokeNativeContextExport(window: BrowserWindow): void {
  operations.get(window)?.abort()
}

/** Owner-authorized Personal pilot. The native consent grants only this bounded offline read. */
export async function exportNativeOfflineContext(
  window: BrowserWindow,
  store: Store
): Promise<void> {
  revokeNativeContextExport(window)
  const controller = new AbortController()
  const { signal } = controller
  operations.set(window, controller)
  const contents = window.webContents
  const frame = contents.mainFrame
  const origin = {
    approvedWindow: window,
    approvedSession: contents.session,
    expectedDocumentUrl: pathToFileURL(join(__dirname, '../renderer/index.html')).href,
    currentAppProfile: () =>
      getOrcaBuildProfile() === 'corporate' ? ('corporate' as const) : ('personal' as const)
  }
  const retire = () => controller.abort()
  const current = () =>
    !signal.aborted &&
    app.isPackaged &&
    getOrcaBuildProfile() !== 'corporate' &&
    verifyProjectSourceWindowDocument(origin, contents, frame)
  if (!current()) {
    operations.delete(window)
    return
  }
  contents.on('did-start-navigation', retire)
  contents.on('render-process-gone', retire)
  window.on('closed', retire)
  const unsubscribe = store.subscribeBeforeMutations(retire)
  try {
    const picked = await dialog.showOpenDialog(window, {
      title: 'Select offline Project events',
      properties: ['openFile'],
      filters: [{ name: 'Offline events JSON', extensions: ['json'] }]
    })
    if (!current() || picked.canceled || picked.filePaths.length !== 1) {
      return
    }
    const loaded = await readOfflineContextFile(picked.filePaths[0]!, signal)
    if (!current()) {
      return
    }
    const projectId = loaded.snapshot.projectId
    const fingerprint = readLocalContextProject(store, projectId)
    if (!fingerprint) {
      throw new Error('Project is not registered for local execution')
    }
    const granted = () => current() && readLocalContextProject(store, projectId) === fingerprint
    const taskChoice = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Choose offline task',
      message: `Project: ${projectId}`,
      detail:
        'Choose the task to review. Imported claims are manual and unverified. No live Project State is read.',
      buttons: ['Cancel', ...loaded.snapshot.tasks.map((task) => task.taskId)],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (!granted() || taskChoice.response < 1) {
      return
    }
    const task = loaded.snapshot.tasks[taskChoice.response - 1]
    if (!task) {
      return
    }
    const now = Date.now()
    const handoff = createOfflineContextExportCandidate(loaded.snapshot, projectId, task.taskId, {
      contextId: randomUUID(),
      selectionGeneration: 1,
      nowMs: now
    })
    if (!handoff) {
      throw new Error('Task cannot be exported')
    }
    const approved = await dialog.showMessageBox(window, {
      type: 'question',
      title: 'Review Context handoff',
      message: `Export Project ${projectId}, Task ${task.taskId} to Codex?`,
      detail: `Manual, unverified import. Review the exact JSON below. This grants this window access to this task for this export only (15 minutes).\nSource SHA-256: ${loaded.sha256}\n\n${handoff.preview.json}`,
      buttons: ['Cancel', 'Choose destination'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (!granted() || approved.response !== 1) {
      return
    }
    const valid = () => granted() && Date.now() >= now && Date.now() < now + 15 * 60_000
    const destination = await dialog.showSaveDialog(window, {
      title: 'Save Context handoff',
      defaultPath: 'context-handoff.json',
      filters: [{ name: 'Context handoff', extensions: ['json'] }]
    })
    if (!valid() || destination.canceled || !destination.filePath) {
      return
    }
    const path = destination.filePath
    if (/^[\\/]{2}/.test(path)) {
      throw new Error('Local destination required')
    }
    const parent = dirname(path)
    const resolved = await realpath(parent)
    const parentStat = await lstat(parent)
    if (
      !valid() ||
      !parentStat.isDirectory() ||
      parentStat.isSymbolicLink() ||
      normalize(resolved) !== normalize(parent)
    ) {
      throw new Error('Redirected destination denied')
    }
    const confirmation = await dialog.showMessageBox(window, {
      type: 'warning',
      title: 'Confirm local export',
      message: 'Save this handoff to the selected location?',
      detail: `${path}\n\nThis file contains project references. It may be included in Git or shared if saved inside a workspace. Existing files will not be overwritten.`,
      buttons: ['Cancel', 'Save file'],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    })
    if (!valid() || confirmation.response !== 1) {
      return
    }
    const finalParent = await realpath(parent)
    const finalStat = await lstat(parent)
    if (
      !valid() ||
      finalParent !== resolved ||
      finalStat.dev !== parentStat.dev ||
      finalStat.ino !== parentStat.ino ||
      finalStat.isSymbolicLink()
    ) {
      throw new Error('Destination changed')
    }
    const validateDestination = () => {
      try {
        const stat = lstatSync(parent)
        return (
          valid() &&
          realpathSync(parent) === resolved &&
          !stat.isSymbolicLink() &&
          stat.isDirectory() &&
          stat.dev === parentStat.dev &&
          stat.ino === parentStat.ino
        )
      } catch {
        return false
      }
    }
    const result = await exportApprovedManualContextHandoffFile(handoff.preview, () =>
      valid()
        ? {
            path,
            selection: handoff.selection,
            candidate: handoff.candidate,
            impactSession: undefined,
            validateDestination
          }
        : null
    )
    if (!current()) {
      return
    }
    await dialog.showMessageBox(window, {
      type: result.ok ? 'info' : 'warning',
      title: 'Context handoff',
      message: result.ok ? 'Context handoff saved' : 'Context handoff was not saved',
      detail: result.ok ? `SHA-256: ${result.pin.sha256}` : result.reason,
      buttons: ['OK']
    })
  } catch {
    if (current()) {
      await dialog.showMessageBox(window, {
        type: 'warning',
        title: 'Context handoff unavailable',
        message:
          'The selected Project, task or local file could not be authorized. No handoff was saved.',
        buttons: ['OK']
      })
    }
  } finally {
    controller.abort()
    unsubscribe()
    contents.removeListener('did-start-navigation', retire)
    contents.removeListener('render-process-gone', retire)
    window.removeListener('closed', retire)
    if (operations.get(window) === controller) {
      operations.delete(window)
    }
  }
}
