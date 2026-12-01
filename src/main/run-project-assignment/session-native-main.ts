import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getAppEnvironment } from '../../shared/app-environment'
import { isSessionNativeDevelopmentBuild } from '../../shared/session-native-build-contract'
import { splitWorktreeId } from '../../shared/worktree/id'
import { mainProcessState as state } from '../startup/main-process-state'
import { eligibleAssignmentProjects } from './project-eligibility'
import { acquireSessionProjectRoot, type SessionProjectRootProducer } from './session-project-root'
import { SessionProjectSource } from './session-project-source'
import { SessionNativeDocument } from './session-native-document'
import { attachSessionNativeExecution } from './session-native-execution'
import { attachSessionNativeOperation } from './session-native-operation'
import { recordSessionNativeOperationEvidence } from './session-native-operation-evidence'
import { createSessionNativeMainHandlers } from './session-native-main-handlers'

export const SESSION_NATIVE_PROFILE =
  'E:/AgentData/Codex/task-work/phase2-item3-session-binding-20261129/profile'
const channels = [
  'isolated-native:enabled',
  'isolated-native:authorize',
  'isolated-native:read',
  'isolated-native:revoke',
  'isolated-native:prepare',
  'isolated-native:submit'
] as const
let previous: (() => void) | undefined
const canonical = (path: string): string => realpathSync.native(path).toLowerCase()

function policy(): boolean {
  try {
    const store = state.store
    const file = (store as unknown as { runtime?: { dataFile?: string } })?.runtime?.dataFile
    const config = JSON.parse(
      readFileSync(join(SESSION_NATIVE_PROFILE, 'session-native.json'), 'utf8')
    )
    return (
      process.platform === 'win32' &&
      !app.isPackaged &&
      isSessionNativeDevelopmentBuild(
        (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__,
        (globalThis as { __ORCA_ISOLATED_NATIVE_BUILD__?: unknown }).__ORCA_ISOLATED_NATIVE_BUILD__
      ) &&
      !state.isServeMode &&
      state.desktopRelayStatus === 'offline' &&
      !!state.runtimeRpc?.getDeviceRegistry() &&
      state.runtimeRpc.getDeviceRegistry()!.listDevices().length === 0 &&
      !!file &&
      canonical(file) === canonical(join(SESSION_NATIVE_PROFILE, 'orca-data.json')) &&
      canonical(app.getPath('userData')) === canonical(SESSION_NATIVE_PROFILE) &&
      canonical(getAppEnvironment().getPath('userData')) === canonical(SESSION_NATIVE_PROFILE) &&
      config?.schemaVersion === 1 &&
      config.enabled === true &&
      Object.keys(config).length === 2
    )
  } catch {
    return false
  }
}

// Only the fixed, isolated development profile can install this composition.
export function attachSessionNativeExecutionWindow(window: BrowserWindow): void {
  previous?.()
  let source: SessionProjectSource | undefined
  let registry: ReturnType<typeof attachSessionNativeExecution> | undefined
  let operations: ReturnType<typeof attachSessionNativeOperation> | undefined
  const cleanups: (() => void)[] = []
  const invalidate = (): void => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('isolated-native:invalidated')
    }
  }
  const document = new SessionNativeDocument(
    window,
    !app.isPackaged && process.env.ELECTRON_RENDERER_URL
      ? new URL(process.env.ELECTRON_RENDERER_URL).href
      : pathToFileURL(resolve(__dirname, '../renderer/index.html')).href,
    () => {
      operations?.revoke()
      source?.revoke()
    }
  )
  cleanups.push(() => document.dispose())
  if (policy() && state.store && state.runtime) {
    try {
      const store = state.store,
        runtime = state.runtime
      const database = runtime
        .getOrchestrationDb()
        .db.prepare('PRAGMA database_list')
        .all()
        .find((row) => row.name === 'main')?.file
      if (
        typeof database !== 'string' ||
        canonical(database) !== canonical(join(SESSION_NATIVE_PROFILE, 'orchestration.db'))
      ) {
        throw new Error('Wrong isolated database')
      }
      // The ahead-of-time addon is packaged beside this exact Main build, never renderer-selected.
      const addon = join(__dirname, 'session-project-root.node')
      const producer = createRequire(addon)(addon) as SessionProjectRootProducer
      const catalog = () => ({
        projects: store.getProjects(),
        setups: store.getProjectHostSetups(),
        repos: store.getRepos()
      })
      const ownershipStamp = () =>
        JSON.stringify([
          catalog(),
          Object.entries(store.getAllWorktreeMetaForHost('local')).map(([id, meta]) => [
            id,
            meta.instanceId,
            meta.projectId,
            meta.projectHostSetupId,
            meta.hostId
          ])
        ])
      source = new SessionProjectSource({
        enabled: () => policy() && !store.isMutationInProgress(),
        session: () => document.current(),
        catalog,
        workspace: (id) => {
          const parsed = splitWorktreeId(id),
            meta = store.getUnambiguousWorktreeMetaForHost(id, 'local')
          if (
            !parsed ||
            !meta?.instanceId ||
            !meta.projectId ||
            !meta.projectHostSetupId ||
            meta.hostId !== 'local' ||
            runtime.getWorkspaceSessionHostIdForWorktree(id) !== 'local' ||
            !eligibleAssignmentProjects(
              catalog(),
              store.getSettings().localWindowsRuntimeDefault,
              process.platform
            ).some((p) => p.id === meta.projectId)
          ) {
            return null
          }
          return {
            id,
            path: parsed.worktreePath,
            repoId: parsed.repoId,
            instanceId: meta.instanceId,
            hostId: meta.hostId,
            projectId: meta.projectId,
            setupId: meta.projectHostSetupId
          }
        },
        subscribe: (listener) => {
          let stamp = ownershipStamp()
          return store.subscribeMutations(() => {
            try {
              const next = ownershipStamp()
              if (next !== stamp) {
                stamp = next
                listener()
              }
            } catch {
              listener()
            }
          })
        },
        acquireRoot: (path) => acquireSessionProjectRoot(path, producer),
        confirm: async (detail) =>
          (
            await dialog.showMessageBox(window, {
              type: 'question',
              message: 'Authorize isolated native Project scope',
              detail,
              buttons: ['Cancel', 'Authorize once'],
              defaultId: 0,
              cancelId: 0,
              noLink: true
            })
          ).response === 1
      })
      registry = attachSessionNativeExecution(runtime, { source, reservationOnly: true })
      operations = attachSessionNativeOperation(runtime, {
        source,
        document,
        enabled: policy,
        allowSubmit: () => false,
        recordEvidence: (operation) =>
          recordSessionNativeOperationEvidence(SESSION_NATIVE_PROFILE, operation)
      })
      cleanups.push(
        operations.subscribe(invalidate),
        () => operations?.dispose(),
        registry.subscribe(invalidate),
        source.subscribe(invalidate),
        () => registry?.dispose(),
        () => source?.dispose()
      )
    } catch {
      operations?.dispose()
      operations = undefined
      source?.dispose()
      registry?.dispose()
      source = undefined
      registry = undefined
    }
  }
  const enabled = (event: Electron.IpcMainInvokeEvent): boolean =>
    !!source && !!registry && policy() && document.accepts(event)
  const handlers = createSessionNativeMainHandlers({
    enabled,
    document,
    source,
    operations,
    read: () => ({ availability: 'NOT_PROVEN' })
  })
  for (const action of ['enabled', 'authorize', 'read', 'revoke', 'prepare', 'submit'] as const) {
    ipcMain.handle(`isolated-native:${action}`, handlers[action])
  }
  const dispose = (): void => {
    for (const cleanup of cleanups.splice(0)) {
      try {
        cleanup()
      } catch {
        /* Continue retiring remaining authorities. */
      }
    }
    for (const channel of channels) {
      ipcMain.removeHandler(channel)
    }
  }
  previous = dispose
  window.webContents.once('destroyed', () => {
    if (previous === dispose) {
      dispose()
      previous = undefined
    }
  })
}
