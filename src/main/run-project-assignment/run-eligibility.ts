import type Database from '../sqlite/sync-database'
import type { RuntimePtyWorktreeRecord } from '../runtime/runtime-terminal-state-records'
import type { TerminalHandleRecord } from '../runtime/runtime-terminal-contracts'
export type LocalRuntimeInspection = {
  handles: Map<string, TerminalHandleRecord>
  ptysById: Map<string, RuntimePtyWorktreeRecord>
  runtimeId: string
  resolveTerminalIdentity(handle: string): { live: boolean }
  getWorktreeIdForTerminalHandle(handle: string): string | null
  getPaneKeyForTerminalHandle(handle: string): string | null
  getPtyRecordForPaneKey(pane: string): RuntimePtyWorktreeRecord | null
  getWorkspaceSessionHostIdForWorktree(workspace: string): string
}

export function inspectAssignmentRun(
  db: Database.Database,
  inspect: LocalRuntimeInspection,
  id: string
): string | null {
  try {
    const run = db
      .prepare(
        `SELECT id, legacy, home_database, coordinator_handle, coordinator_pane_key, consumer_generation FROM runs WHERE id = ?`
      )
      .get(id)
    if (
      !run ||
      run.legacy !== 0 ||
      run.home_database !== 'this_database' ||
      typeof run.coordinator_handle !== 'string' ||
      typeof run.coordinator_pane_key !== 'string'
    ) {
      return null
    }
    const handle = inspect.handles.get(run.coordinator_handle)
    if (
      !handle ||
      handle.handle !== run.coordinator_handle ||
      handle.runtimeId !== inspect.runtimeId ||
      !handle.ptyId
    ) {
      return null
    }
    if (!inspect.resolveTerminalIdentity(run.coordinator_handle).live) {
      return null
    }
    const pane = inspect.getPaneKeyForTerminalHandle(run.coordinator_handle)
    const workspace = inspect.getWorktreeIdForTerminalHandle(run.coordinator_handle)
    const pty = pane ? inspect.getPtyRecordForPaneKey(pane) : null
    if (
      !workspace ||
      pane !== run.coordinator_pane_key ||
      !pty ||
      inspect.ptysById.get(handle.ptyId) !== pty ||
      pty.ptyId !== handle.ptyId ||
      handle.worktreeId !== workspace ||
      pty.worktreeId !== workspace ||
      pty.connected !== true ||
      pty.connectionId !== null ||
      pty.isWsl !== false ||
      pty.wslDistro !== null ||
      !pty.incarnationId ||
      inspect.getWorkspaceSessionHostIdForWorktree(workspace) !== 'local'
    ) {
      return null
    }
    return JSON.stringify([run, workspace, pty.ptyId, pty.incarnationId, pty.paneKey])
  } catch {
    return null
  }
}
