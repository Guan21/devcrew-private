import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getAppEnvironment } from '../../shared/app-environment'
import { isSessionNativeDevelopmentBuild } from '../../shared/session-native-build-contract'
import { DEFAULT_LOCAL_ORCA_PROFILE_ID } from '../../shared/orca-profiles'
import { splitWorktreeId } from '../../shared/worktree/id'
import { mainProcessState as state } from '../startup/main-process-state'
import {
  getOrcaProfileDataFile,
  getOrcaProfileDirectory,
  getOrcaProfilesDirectory
} from '../orca-profiles/profile-storage-paths'
import { eligibleAssignmentProjects } from './project-eligibility'
import { acquireSessionProjectRoot, type SessionProjectRootProducer } from './session-project-root'
import { SessionProjectSource } from './session-project-source'
import { SessionNativeDocument } from './session-native-document'
import { attachSessionNativeExecution } from './session-native-execution'
import { attachSessionNativeOperation } from './session-native-operation'
import { recordSessionNativeOperationEvidence } from './session-native-operation-evidence'
import { createSessionNativeMainHandlers } from './session-native-main-handlers'
import { SessionNativeAttemptResults } from './session-native-attempt-results'

export const SESSION_NATIVE_PROFILE = 'C:/dae9/profile'
const channels = [
  'isolated-native:enabled',
  'isolated-native:authorize',
  'isolated-native:read',
  'isolated-native:revoke',
  'isolated-native:prepare',
  'isolated-native:submit',
  'isolated-native:read-attempt'
] as const
let previous: (() => void) | undefined
let pending: { window: BrowserWindow; install: () => void } | undefined

export function completeSessionNativeExecutionStartup(
  window: BrowserWindow,
  rpcStarted: boolean
): void {
  if (rpcStarted && pending?.window === window) {
    pending.install()
  }
}
const canonical = (path: string): string => realpathSync.native(path).toLowerCase()
const spelling = (path: string): string => path.replaceAll('\\', '/').toLowerCase()
const fixedPath = (actual: unknown, expected: string): boolean =>
  typeof actual === 'string' &&
  spelling(actual) === spelling(expected) &&
  !lstatSync(expected).isSymbolicLink() &&
  spelling(canonical(actual)) === spelling(expected)

function fixedProfileStore(file: unknown): boolean {
  const active = state.activeOrcaProfile
  const profiles = getOrcaProfilesDirectory(SESSION_NATIVE_PROFILE)
  const directory = getOrcaProfileDirectory(DEFAULT_LOCAL_ORCA_PROFILE_ID, SESSION_NATIVE_PROFILE)
  const dataFile = getOrcaProfileDataFile(DEFAULT_LOCAL_ORCA_PROFILE_ID, SESSION_NATIVE_PROFILE)
  return (
    active?.index.activeProfileId === DEFAULT_LOCAL_ORCA_PROFILE_ID &&
    active.profile.id === DEFAULT_LOCAL_ORCA_PROFILE_ID &&
    active.profile.kind === 'local' &&
    fixedPath(app.getPath('userData'), SESSION_NATIVE_PROFILE) &&
    fixedPath(getAppEnvironment().getPath('userData'), SESSION_NATIVE_PROFILE) &&
    fixedPath(profiles, profiles) &&
    fixedPath(active.profileDirectory, directory) &&
    fixedPath(active.dataFile, dataFile) &&
    fixedPath(file, dataFile)
  )
}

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
      fixedProfileStore(file) &&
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
  let results: SessionNativeAttemptResults | undefined
  const cleanups: (() => void)[] = []
  const store = state.store,
    runtime = state.runtime,
    runtimeRpc = state.runtimeRpc
  const activeProfile = state.activeOrcaProfile
  let disposed = false
  const contextCurrent = (): boolean =>
    !disposed &&
    !window.isDestroyed() &&
    !window.webContents.isDestroyed() &&
    state.store === store &&
    state.runtime === runtime &&
    state.runtimeRpc === runtimeRpc &&
    state.activeOrcaProfile === activeProfile
  const enabledPolicy = (): boolean => contextCurrent() && policy()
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
  const install = (): void => {
    if (!enabledPolicy() || !store || !runtime) {
      return
    }
    if (pending?.install === install) {
      pending = undefined
    }
    try {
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
        enabled: () => enabledPolicy() && !store.isMutationInProgress(),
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
      results = new SessionNativeAttemptResults(runtime.getOrchestrationDb())
      // PTY lacks a verified Main request -> provider thread/turn protocol binding.
      registry = attachSessionNativeExecution(runtime, { source, reservationOnly: true, results })
      operations = attachSessionNativeOperation(runtime, {
        source,
        document,
        enabled: enabledPolicy,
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
      results = undefined
    }
  }
  pending = { window, install }
  install()
  const enabled = (event: Electron.IpcMainInvokeEvent): boolean =>
    !!source && !!registry && enabledPolicy() && document.accepts(event)
  const handlers = createSessionNativeMainHandlers({
    enabled,
    document,
    get source() {
      return source
    },
    get operations() {
      return operations
    },
    readAttempt: (selector) =>
      results?.read(selector) ?? { availability: 'NOT_PROVEN', reason: 'AUTHORIZATION_REQUIRED' }
  })
  for (const action of ['enabled', 'authorize', 'read', 'revoke', 'prepare', 'submit'] as const) {
    ipcMain.handle(`isolated-native:${action}`, handlers[action])
  }
  ipcMain.handle('isolated-native:read-attempt', handlers.readAttempt)
  const dispose = (): void => {
    disposed = true
    if (pending?.install === install) {
      pending = undefined
    }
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
