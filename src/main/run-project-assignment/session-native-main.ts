import {
  SESSION_NATIVE_PROFILE,
  sessionNativeDevelopmentPolicy
} from './session-native-development-profile'
import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import { createRequire } from 'node:module'
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { splitWorktreeId } from '../../shared/worktree/id'
import { mainProcessState as state } from '../startup/main-process-state'
import { eligibleAssignmentProjects } from './project-eligibility'
import { acquireSessionProjectRoot, type SessionProjectRootProducer } from './session-project-root'
import { SessionProjectSource } from './session-project-source'
import { SessionNativeDocument } from './session-native-document'
import { createSessionNativeStructuredOperation } from './session-native-structured-operation'
import { readSessionNativeOfflineLaunch } from './session-native-offline-launch'
import { recordSessionNativeAdmissionEvidence } from './session-native-operation-evidence'
import { createSessionNativeMainHandlers } from './session-native-main-handlers'
import { SessionNativeAttemptResults } from './session-native-attempt-results'
import {
  readPersonalExecutionProfile,
  afterPersonalExecutionProfilePersistence
} from './personal-execution-main-profile'
import {
  readPersonalExecutionAccount,
  preparePersonalExecutionAccount,
  confirmPersonalExecutionTask
} from './personal-execution-account'
import { readSessionNativePersonalLaunch } from './session-native-personal-launch'
import { resolveLoginShellEnvironment } from '../startup/login-shell-environment'
import { listSessionNativeWorkspaces } from './session-native-workspaces'

export { SESSION_NATIVE_PROFILE } from './session-native-development-profile'
const channels = [
  'isolated-native:enabled',
  'isolated-native:authorize',
  'isolated-native:read',
  'isolated-native:revoke',
  'isolated-native:prepare',
  'isolated-native:submit',
  'isolated-native:read-attempt',
  'isolated-native:workspaces',
  'isolated-native:list-attempts'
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
const canonical = (path: string): string =>
  process.platform === 'win32' ? realpathSync.native(path).toLowerCase() : realpathSync.native(path)
function policy(): boolean {
  return app.isPackaged ? readPersonalExecutionProfile() !== null : sessionNativeDevelopmentPolicy()
}

// Main derives installed Personal authority separately from the isolated QA profile.
export function attachSessionNativeExecutionWindow(window: BrowserWindow): void {
  previous?.()
  let source: SessionProjectSource | undefined
  let operations: ReturnType<typeof createSessionNativeStructuredOperation> | undefined
  let results: SessionNativeAttemptResults | undefined
  const cleanups: (() => void)[] = []
  const store = state.store,
    runtime = state.runtime,
    runtimeRpc = state.runtimeRpc
  const activeProfile = state.activeOrcaProfile
  const personal = app.isPackaged
  let environment: NodeJS.ProcessEnv | null = null
  if (personal) {
    void resolveLoginShellEnvironment()
      .then((value) => {
        environment = value
      })
      .catch(() => {})
  }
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
      if (personal) {
        cleanups.push(
          afterPersonalExecutionProfilePersistence(contextCurrent, () => {
            if (pending?.install === install) {
              install()
            }
          })
        )
      }
      return
    }
    if (pending?.install === install) {
      pending = undefined
    }
    try {
      const profileRoot = personal ? readPersonalExecutionProfile()?.root : SESSION_NATIVE_PROFILE
      const database = runtime
        .getOrchestrationDb()
        .db.prepare('PRAGMA database_list')
        .all()
        .find((row) => row.name === 'main')?.file
      if (
        typeof database !== 'string' ||
        !profileRoot ||
        canonical(database) !== canonical(join(profileRoot, 'orchestration.db'))
      ) {
        throw new Error('Wrong isolated database')
      }
      // The ahead-of-time addon is packaged beside this exact Main build, never renderer-selected.
      const addon = app.isPackaged
        ? join(process.resourcesPath, 'session-native', 'session-project-root.node')
        : join(__dirname, 'session-project-root.node')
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
              message: personal
                ? 'Authorize local Project scope for 60 seconds'
                : 'Authorize isolated native Project scope',
              detail,
              buttons: ['Cancel', 'Authorize once'],
              defaultId: 0,
              cancelId: 0,
              noLink: true
            })
          ).response === 1
      })
      results = new SessionNativeAttemptResults(runtime.getOrchestrationDb())
      operations = createSessionNativeStructuredOperation({
        db: runtime.getOrchestrationDb(),
        results,
        source,
        document,
        enabled: enabledPolicy,
        personal,
        confirmPrompt: personal
          ? ({ prompt, canonicalRoot }) =>
              confirmPersonalExecutionTask(
                window,
                environment,
                enabledPolicy,
                prompt,
                canonicalRoot
              )
          : undefined,
        readLaunch: (cwd) =>
          personal
            ? preparePersonalExecutionAccount(environment)
              ? readSessionNativePersonalLaunch(cwd, {
                  selection: () => readPersonalExecutionAccount(environment)
                })
              : null
            : readSessionNativeOfflineLaunch(SESSION_NATIVE_PROFILE, cwd),
        recordEvidence: (evidence) =>
          recordSessionNativeAdmissionEvidence(
            personal
              ? join(profileRoot, 'profiles', activeProfile!.profile.id)
              : SESSION_NATIVE_PROFILE,
            evidence
          )
      })
      cleanups.push(
        operations.subscribe(invalidate),
        () => operations?.dispose(),
        source.subscribe(invalidate),
        () => source?.dispose()
      )
      invalidate()
    } catch {
      operations?.dispose()
      operations = undefined
      source?.dispose()
      source = undefined
      results = undefined
    }
  }
  pending = { window, install }
  install()
  const enabled = (event: Electron.IpcMainInvokeEvent): boolean =>
    !!source && !!operations && enabledPolicy() && document.accepts(event)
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
      results?.read(selector) ?? { availability: 'NOT_PROVEN', reason: 'AUTHORIZATION_REQUIRED' },
    listWorkspaces: listSessionNativeWorkspaces,
    listAttempts: (scope) => results?.list(scope) ?? []
  })
  for (const action of ['enabled', 'authorize', 'read', 'revoke', 'prepare', 'submit'] as const) {
    ipcMain.handle(`isolated-native:${action}`, handlers[action])
  }
  ipcMain.handle('isolated-native:read-attempt', handlers.readAttempt)
  ipcMain.handle('isolated-native:workspaces', handlers.workspaces)
  ipcMain.handle('isolated-native:list-attempts', handlers.listAttempts)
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
