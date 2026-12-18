import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db'
import { inspectAssignmentRun, type LocalRuntimeInspection } from './run-eligibility'
import type { RuntimePtyWorktreeRecord } from '../runtime/runtime-terminal-state-records'
import type { TerminalHandleRecord } from '../runtime/runtime-terminal-contracts'

describe('Main current Run coordinator local identity', () => {
  const opened: OrchestrationDb[] = []
  afterEach(() => {
    for (const db of opened.splice(0)) {
      db.close()
    }
  })
  function fixture() {
    const db = new OrchestrationDb(':memory:')
    opened.push(db)
    const run = db.createRun({
      objective: 'private',
      coordinatorHandle: 'h',
      coordinatorPaneKey: 'pane'
    })
    const pty = {
      ptyId: 'pty',
      incarnationId: 'incarnation',
      worktreeId: 'folder:f',
      paneKey: 'pane',
      connected: true,
      connectionId: null,
      isWsl: false,
      wslDistro: null
    } as unknown as RuntimePtyWorktreeRecord
    const handle = {
      handle: 'h',
      runtimeId: 'runtime',
      worktreeId: 'folder:f',
      ptyId: 'pty'
    } as TerminalHandleRecord
    const runtime: LocalRuntimeInspection = {
      handles: new Map([['h', handle]]),
      ptysById: new Map([['pty', pty]]),
      runtimeId: 'runtime',
      resolveTerminalIdentity: () => ({ live: true }),
      getWorktreeIdForTerminalHandle: () => 'folder:f',
      getPaneKeyForTerminalHandle: () => 'pane',
      getPtyRecordForPaneKey: () => pty,
      getWorkspaceSessionHostIdForWorktree: () => 'local'
    }
    return { db, run, pty, runtime }
  }
  it('accepts corroborated folder workspace and changes fingerprint with durable coordinator generation', () => {
    const f = fixture()
    const before = inspectAssignmentRun(f.db.db, f.runtime, f.run.id)
    expect(before).toBeTypeOf('string')
    expect(before).not.toContain('private')
    f.db.db
      .prepare('UPDATE runs SET consumer_generation=consumer_generation+1 WHERE id=?')
      .run(f.run.id)
    expect(inspectAssignmentRun(f.db.db, f.runtime, f.run.id)).not.toBe(before)
  })
  it('refuses stale handles even if fallback pane resolution and identity report a live replacement', () => {
    const f = fixture()
    f.runtime.handles.delete('h')
    expect(inspectAssignmentRun(f.db.db, f.runtime, f.run.id)).toBeNull()
    f.runtime.handles.set('h', {
      handle: 'h',
      runtimeId: 'runtime',
      worktreeId: 'folder:f',
      ptyId: 'old-pty'
    } as TerminalHandleRecord)
    expect(inspectAssignmentRun(f.db.db, f.runtime, f.run.id)).toBeNull()
  })
  it.each([
    'ssh',
    'wsl',
    'unknown',
    'disconnected',
    'paired',
    'unverifiable',
    'legacy',
    'foreign'
  ] as const)('denies %s identity', (kind) => {
    const f = fixture()
    if (kind === 'ssh') {
      f.pty.connectionId = 'ssh-host'
    }
    if (kind === 'wsl') {
      f.pty.isWsl = true
    }
    if (kind === 'unknown') {
      f.pty.isWsl = null
    }
    if (kind === 'disconnected') {
      f.pty.connected = false
    }
    if (kind === 'paired') {
      f.runtime.getWorkspaceSessionHostIdForWorktree = () => 'runtime:remote'
    }
    if (kind === 'unverifiable') {
      f.runtime.resolveTerminalIdentity = () => ({ live: false })
    }
    if (kind === 'legacy') {
      f.db.db.prepare('UPDATE runs SET legacy=1 WHERE id=?').run(f.run.id)
    }
    if (kind === 'foreign') {
      f.db.db.prepare("UPDATE runs SET home_database='other_database' WHERE id=?").run(f.run.id)
    }
    expect(inspectAssignmentRun(f.db.db, f.runtime, f.run.id)).toBeNull()
  })
})
