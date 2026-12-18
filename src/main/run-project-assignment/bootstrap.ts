import { app, dialog, ipcMain, type BrowserWindow } from 'electron'
import {
  attachSessionNativeExecutionWindow,
  completeSessionNativeExecutionStartup
} from './session-native-main'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { getAppEnvironment } from '../../shared/app-environment'
import { getCanonicalUserDataPath } from '../persistence'
import { mainProcessState as state } from '../startup/main-process-state'
import { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import { installRunProjectAssignmentSchema } from '../runtime/orchestration/db/run-project-assignment-schema'
import { inspectAssignmentRun, type LocalRuntimeInspection } from './run-eligibility'
import { candidatePolicy } from './candidate-policy'
import { RunAssignmentController } from './controller'
import { LocalRunRecordsReader } from './local-run-records'
import { eligibleAssignmentProjects } from './project-eligibility'
import {
  readPersonalExecutionProfile,
  afterPersonalExecutionProfilePersistence
} from './personal-execution-main-profile'
import {
  attachNativeRunAdmissions,
  invalidateNativeRunAdmissions,
  inspectNativeRunAdmission,
  nativeRunExecutionIdentity
} from './native-run-admission'

export const RUN_ASSIGNMENT_CANDIDATE_ROOT =
  'E:/AgentData/Codex/task-work/devcrew-item3-20261126/userData'
const CHANNELS = [
  'run-assignment:options',
  'run-assignment:select',
  'run-assignment:mutate',
  'run-assignment:records'
] as const
let disposePrevious: (() => void) | undefined
let pending: { window: BrowserWindow; install(): void } | undefined

export function completeRunProjectAssignmentStartup(
  window: BrowserWindow,
  rpcStarted: boolean
): void {
  completeSessionNativeExecutionStartup(window, rpcStarted)
  if (rpcStarted && pending?.window === window) {
    pending.install()
  }
}

function canonical(path: string): string {
  const actual = realpathSync.native(path)
  return process.platform === 'win32' ? actual.toLowerCase() : actual
}

function policy(): boolean {
  try {
    if (app.isPackaged) {
      return readPersonalExecutionProfile() !== null
    }
    if (process.platform !== 'win32') {
      return false
    }
    const expected = canonical(RUN_ASSIGNMENT_CANDIDATE_ROOT)
    if (expected !== resolve(RUN_ASSIGNMENT_CANDIDATE_ROOT).toLowerCase()) {
      return false
    }
    const storeFile = (state.store as unknown as { runtime?: { dataFile?: string } })?.runtime
      ?.dataFile
    const pathsCoherent =
      !!storeFile &&
      canonical(storeFile) === join(expected, 'orca-data.json').toLowerCase() &&
      [
        app.getPath('userData'),
        getAppEnvironment().getPath('userData'),
        getCanonicalUserDataPath(),
        dirname(storeFile)
      ].every((path) => canonical(path) === expected)
    if (!pathsCoherent) {
      return false
    }
    const config = JSON.parse(
      readFileSync(join(RUN_ASSIGNMENT_CANDIDATE_ROOT, 'run-assignment-candidate.json'), 'utf8')
    )
    return candidatePolicy({
      stampedProfile: (globalThis as { __ORCA_BUILD_PROFILE__?: unknown }).__ORCA_BUILD_PROFILE__,
      explicitConfig:
        config?.enabled === true && config?.schemaVersion === 1 && Object.keys(config).length === 2,
      pathsCoherent,
      serve: state.isServeMode,
      paired:
        !state.runtimeRpc?.getDeviceRegistry() ||
        state.runtimeRpc.getDeviceRegistry()!.listDevices().length > 0,
      remote: state.desktopRelayStatus !== 'offline'
    })
  } catch {
    return false
  }
}

export function attachRunProjectAssignment(window: BrowserWindow): void {
  attachSessionNativeExecutionWindow(window)
  disposePrevious?.()
  let controller: RunAssignmentController | undefined
  let disposed = false
  const cleanups: (() => void)[] = []
  const invalidateRecords = (): void => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send('run-assignment:records-invalidated')
    }
  }
  const profile = app.isPackaged ? 'personal' : 'isolated-development'
  const originalStore = state.store,
    originalRuntime = state.runtime,
    originalProfile = state.activeOrcaProfile,
    originalRpc = state.runtimeRpc,
    originalCatalog = state.projectSourceCatalog
  const contextCurrent = () =>
    !disposed &&
    !window.isDestroyed() &&
    !window.webContents.isDestroyed() &&
    state.store === originalStore &&
    state.runtime === originalRuntime &&
    state.activeOrcaProfile === originalProfile &&
    state.runtimeRpc === originalRpc &&
    state.projectSourceCatalog === originalCatalog
  const currentPolicy = () => contextCurrent() && policy()
  const install = (): void => {
    if (!currentPolicy() || !state.runtime || !state.projectSourceCatalog || !state.store) {
      if (app.isPackaged) {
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
      const runtime = state.runtime
      const catalog = state.projectSourceCatalog
      const db = runtime.getOrchestrationDb().db
      const dbFile = db
        .prepare('PRAGMA database_list')
        .all()
        .find((entry) => entry.name === 'main')?.file
      if (
        typeof dbFile !== 'string' ||
        canonical(dbFile) !==
          canonical(
            readPersonalExecutionProfile()?.database ??
              join(RUN_ASSIGNMENT_CANDIDATE_ROOT, 'orchestration.db')
          )
      ) {
        throw new Error('Assignment candidate database mismatch')
      }
      installRunProjectAssignmentSchema(db)
      const ledger = new RunProjectAssignmentLedger(db)
      let recordsReader: LocalRunRecordsReader | undefined
      cleanups.push(() => recordsReader?.close())
      ledger.maintenance()
      let healthy = true
      cleanups.push(attachNativeRunAdmissions(runtime, () => healthy && currentPolicy()))
      cleanups.push(catalog.subscribe(() => invalidateNativeRunAdmissions(runtime)))
      const inspectRun = (id: string): string | null => {
        const eligible = inspectAssignmentRun(db, runtime as unknown as LocalRuntimeInspection, id)
        return eligible === null
          ? null
          : JSON.stringify([eligible, inspectNativeRunAdmission(runtime, id)?.epoch ?? null])
      }
      const currentIds = (): Set<string> => new Set(state.store!.getProjects().map((p) => p.id))
      let projects = currentIds()
      const staleProjects = db
        .prepare(`SELECT DISTINCT project_id AS id FROM run_project_assignment_log
      UNION SELECT current_project_id AS id FROM run_project_assignment_state WHERE current_project_id IS NOT NULL`)
        .all()
      for (const row of staleProjects) {
        if (typeof row.id === 'string' && !projects.has(row.id)) {
          ledger.purgeProject(row.id)
        }
      }
      const unsubscribePurge = state.store.subscribeMutations(() => {
        invalidateNativeRunAdmissions(runtime)
        try {
          const next = currentIds()
          for (const projectId of projects) {
            if (!next.has(projectId)) {
              ledger.purgeProject(projectId)
            }
          }
          projects = next
        } catch {
          healthy = false
        }
      })
      cleanups.push(unsubscribePurge)
      const retentionTimer = setInterval(() => {
        try {
          ledger.maintenance()
        } catch {
          healthy = false
        }
      }, 60 * 60_000)
      retentionTimer.unref()
      cleanups.push(() => clearInterval(retentionTimer))
      window.webContents.once('destroyed', () => clearInterval(retentionTimer))
      window.webContents.once('destroyed', unsubscribePurge)
      controller = new RunAssignmentController({
        window,
        exactURL:
          !app.isPackaged && process.env.ELECTRON_RENDERER_URL
            ? new URL(process.env.ELECTRON_RENDERER_URL).href
            : pathToFileURL(resolve(__dirname, '../renderer/index.html')).href,
        enabled: () => healthy && currentPolicy(),
        profile,
        ledger,
        readRecords: (scope) => {
          recordsReader ??= new LocalRunRecordsReader(dbFile)
          return recordsReader.read(scope)
        },
        listRunIds: () =>
          (
            db
              .prepare(
                `SELECT id FROM runs WHERE legacy=0 AND home_database='this_database' ORDER BY created_at DESC, id LIMIT 100`
              )
              .all() as { id: string }[]
          ).map((run) => run.id),
        inspectRun,
        executionIdentity: (id) => nativeRunExecutionIdentity(runtime, id),
        projects: () =>
          eligibleAssignmentProjects(
            catalog.readCatalog(),
            state.store!.getSettings().localWindowsRuntimeDefault,
            process.platform
          ),
        subscribeCatalog: (listener) =>
          catalog.subscribe(() => {
            listener()
            invalidateRecords()
          }),
        confirm: async (detail) =>
          (
            await dialog.showMessageBox(window, {
              type: 'question',
              title: 'Run Project declaration',
              message: 'Confirm organizational Run declaration',
              detail,
              buttons: ['Cancel', 'Confirm'],
              defaultId: 0,
              cancelId: 0,
              noLink: true
            })
          ).response === 1
      })
      cleanups.push(() => {
        healthy = false
        controller?.dispose()
      })
    } catch {
      for (const cleanup of cleanups.splice(0)) {
        cleanup()
      }
      controller = undefined
    }
  }
  pending = { window, install }
  install()
  const unavailable = (): never => {
    throw new Error('Assignment unavailable')
  }
  ipcMain.handle(
    CHANNELS[0],
    (event) => controller?.options(event) ?? { enabled: false, profile, runs: [], projects: [] }
  )
  ipcMain.handle(CHANNELS[1], (event, value) =>
    controller ? controller.select(event, value) : unavailable()
  )
  ipcMain.handle(CHANNELS[2], async (event, value) => {
    const result = controller ? await controller.mutate(event, value) : unavailable()
    invalidateRecords()
    return result
  })
  ipcMain.handle(CHANNELS[3], (event, value) =>
    controller ? controller.records(event, value) : unavailable()
  )
  const dispose = (): void => {
    disposed = true
    if (pending?.install === install) {
      pending = undefined
    }
    for (const cleanup of cleanups.splice(0)) {
      cleanup()
    }
    for (const channel of CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
  disposePrevious = dispose
  window.webContents.once('destroyed', () => {
    if (disposePrevious === dispose) {
      dispose()
      disposePrevious = undefined
    }
  })
}
