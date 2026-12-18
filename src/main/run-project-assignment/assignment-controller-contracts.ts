import type { BrowserWindow } from 'electron'
import type {
  RunAssignmentOptions,
  RunExecutionIdentity
} from '../../shared/run-project-assignment'
import type { RunProjectAssignmentLedger } from '../runtime/orchestration/db/run-project-assignment-ledger'
import type { LocalRunRecords } from '../../shared/local-run-records'
import type { ConfirmedRecordsScope } from './local-run-records'

export type Dependencies = {
  window: BrowserWindow
  exactURL: string
  enabled: () => boolean
  profile: RunAssignmentOptions['profile']
  ledger: Pick<RunProjectAssignmentLedger, 'state' | 'append' | 'clearHistory'>
  listRunIds: () => string[]
  inspectRun: (id: string) => string | null
  executionIdentity?: (id: string) => RunExecutionIdentity
  readRecords?: (scope: ConfirmedRecordsScope) => LocalRunRecords
  projects: () => { id: string; label: string }[]
  subscribeCatalog: (listener: () => void) => () => void
  confirm: (detail: string) => Promise<boolean>
  now?: () => number
}

export type Selection = {
  id: string
  runId: string
  projectId: string | null
  revision: number
  epoch: number
  runIdentity: string
  runIncarnation: string
  expires: number
}
