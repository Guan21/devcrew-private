import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  checkSessionNativeOperationLedger,
  commitSessionNativeDispatch,
  createSessionNativeRunTask,
  SessionNativeOperationCommitError,
  type SessionNativeOperationLedger
} from './session-native-operation-domain'
import {
  createSessionNativeRetirementTicket,
  retireSessionNativeOperation
} from './session-native-operation-retirement'

describe('session native operation DB lifecycle', () => {
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  const coordinator = {
    terminalHandle: 'term_coord',
    paneKey: 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    processIncarnation: 'pty_coord:1'
  }
  const agent = {
    terminalHandle: 'term_agent',
    paneKey: 'tab_agent:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    processIncarnation: 'pty_agent:1',
    launchTokenHash: 'launch-hash'
  }
  beforeEach(() => {
    db = new OrchestrationDb(':memory:')
    runtime = {
      getOrchestrationDb: () => db,
      getOrchestrationDispatchAuthority: (handle: string) =>
        handle === coordinator.terminalHandle ? coordinator : agent,
      getNestedWorkerMaxDepth: () => 3,
      cancelMessageWaiters: vi.fn()
    } as unknown as OrcaRuntimeService
  })
  afterEach(() => db.close())
  const prepare = () =>
    createSessionNativeRunTask(runtime, {
      coordinatorHandle: coordinator.terminalHandle,
      coordinatorPaneKey: coordinator.paneKey,
      coordinatorProcessIncarnation: coordinator.processIncarnation,
      prompt: 'fixed prompt',
      checkCurrent() {},
      captureRunCreation: () => ({ complete: vi.fn(), discard: vi.fn() })
    })
  const submit = (ledger: ReturnType<typeof prepare>) =>
    commitSessionNativeDispatch(runtime, ledger, {
      agentHandle: agent.terminalHandle,
      agentPaneKey: agent.paneKey,
      agentProcessIncarnation: agent.processIncarnation,
      agentLaunchTokenHash: agent.launchTokenHash,
      checkCurrent() {}
    })
  const ticket = (ledger: ReturnType<typeof prepare>, isCurrentSlot = () => true) =>
    createSessionNativeRetirementTicket(runtime, ledger, {
      isCurrentSlot,
      identitiesMatch: () => true
    })

  it('prepare creates only exact coordinator Run and ready Task, without dispatch or capability', () => {
    const ledger = prepare()
    expect(ledger.task).toMatchObject({
      status: 'ready',
      created_by_terminal_handle: coordinator.terminalHandle,
      created_by_process_incarnation: coordinator.processIncarnation
    })
    expect(db.getDispatchContext(ledger.task!.id)).toBeUndefined()
    expect(checkSessionNativeOperationLedger(runtime, ledger)).toBe(true)
    expect(Object.isFrozen(ledger.task)).toBe(true)
  })
  it('atomically dispatches and mints, capturing the post-mint generation', () => {
    const ledger = submit(prepare())
    expect(ledger.task?.status).toBe('dispatched')
    expect(ledger.dispatch?.consumer_generation).toBeGreaterThan(0)
    expect(ledger.dispatch?.capability_hash).toBeTruthy()
    expect(ledger.dispatch).toEqual(db.getDispatchContextById(ledger.dispatch!.id))
    expect(checkSessionNativeOperationLedger(runtime, ledger)).toBe(true)
  })
  it('retains a determined Run commit when capture completion fails before Task creation', () => {
    let partial: SessionNativeOperationLedger | undefined
    const discard = vi.fn()
    expect(() =>
      createSessionNativeRunTask(runtime, {
        coordinatorHandle: coordinator.terminalHandle,
        coordinatorPaneKey: coordinator.paneKey,
        coordinatorProcessIncarnation: coordinator.processIncarnation,
        prompt: 'fixed prompt',
        checkCurrent() {},
        onLedger: (value) => {
          partial = value
        },
        captureRunCreation: () => ({
          complete: () => {
            throw new Error('capture rejected')
          },
          discard
        })
      })
    ).toThrow('capture rejected')
    expect(partial?.run.id).toBeTruthy()
    expect(partial?.task).toBeUndefined()
    expect(discard).toHaveBeenCalledOnce()
    expect(retireSessionNativeOperation(ticket(partial!), 'failed').status).toBe('RETIRED')
    expect(db.getRun(partial!.run.id)).toBeDefined()
  })
  it('never retries Task creation after an uncertain post-write error', () => {
    const createTask = db.createTask.bind(db)
    const create = vi.spyOn(db, 'createTask').mockImplementation((params) => {
      createTask(params)
      throw new Error('Task read after commit failed')
    })
    expect(() => prepare()).toThrow(SessionNativeOperationCommitError)
    expect(create).toHaveBeenCalledOnce()
    expect(db.db.prepare('SELECT COUNT(*) AS count FROM tasks').get()).toMatchObject({ count: 1 })
  })
  it('rolls back dispatch and Task when capability fence fails', () => {
    const ledger = prepare()
    vi.spyOn(db, 'fenceOutstandingMailboxDelivery').mockImplementation(() => {
      throw new Error('fence failed')
    })
    expect(() => submit(ledger)).toThrow('fence failed')
    expect(db.getTask(ledger.task!.id)?.status).toBe('ready')
    expect(db.getDispatchContext(ledger.task!.id)).toBeUndefined()
  })
  it('preserves both Run COMMIT and rollback failures without retrying creation', () => {
    const exec = db.db.exec.bind(db.db)
    const commitError = new Error('Run commit unknown')
    const rollbackError = new Error('Run rollback unknown')
    vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        throw commitError
      }
      if (sql === 'ROLLBACK') {
        throw rollbackError
      }
      return exec(sql)
    })
    try {
      prepare()
      throw new Error('expected uncertain creation')
    } catch (error) {
      expect(error).toMatchObject({ firstError: { errors: [commitError, rollbackError] } })
    }
  })
  it('retires exactly once without exposing ready after dispatch', () => {
    const ledger = submit(prepare())
    const original = ticket(ledger)
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe('RETIRED')
    expect(db.getTask(ledger.task!.id)?.status).toBe('failed')
    expect(db.getDispatchContextById(ledger.dispatch!.id)).toMatchObject({
      status: 'failed',
      capability_revoked_at: expect.any(String)
    })
    expect(retireSessionNativeOperation(original, 'different reason').status).toBe(
      'ALREADY_RETIRED'
    )
  })
  it.each(['completed', 'replacement', 'generation', 'new-slot'])(
    'leaves business rows unchanged after %s',
    (change) => {
      const ledger = submit(prepare())
      let current = true
      const original = ticket(ledger, () => current)
      if (change === 'completed') {
        db.updateTaskStatus(ledger.task!.id, 'completed')
      }
      if (change === 'replacement') {
        db.createRun({
          objective: 'next',
          coordinatorHandle: coordinator.terminalHandle,
          coordinatorPaneKey: coordinator.paneKey
        })
      }
      if (change === 'generation') {
        db.mintDispatchCapability({
          dispatchId: ledger.dispatch!.id,
          paneKey: agent.paneKey,
          processIncarnation: agent.processIncarnation
        })
      }
      if (change === 'new-slot') {
        current = false
      }
      const before = JSON.stringify([
        db.getTask(ledger.task!.id),
        db.getDispatchContextById(ledger.dispatch!.id)
      ])
      expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
        'CLEANUP_SKIPPED_IDENTITY_CHANGED'
      )
      expect(
        JSON.stringify([
          db.getTask(ledger.task!.id),
          db.getDispatchContextById(ledger.dispatch!.id)
        ])
      ).toBe(before)
    }
  )
  it('retirement rechecks the current slot after acquiring the writer lock', () => {
    const ledger = prepare()
    let current = true
    const original = ticket(ledger, () => current)
    const exec = db.db.exec.bind(db.db)
    vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
      const result = exec(sql)
      if (sql === 'BEGIN IMMEDIATE') {
        current = false
      }
      return result
    })
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
      'CLEANUP_SKIPPED_IDENTITY_CHANGED'
    )
    expect(db.getTask(ledger.task!.id)?.status).toBe('ready')
  })
  it.each(['completed', 'extra-active', 'worker'])(
    'rechecks %s inside the writer lock without touching replacement state',
    (change) => {
      const ledger = submit(prepare())
      const original = ticket(ledger)
      const exec = db.db.exec.bind(db.db)
      const writer = vi.spyOn(db, 'updateTaskStatus')
      let afterTakeover: string | undefined
      vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
        const result = exec(sql)
        if (sql === 'BEGIN IMMEDIATE') {
          if (change === 'completed') {
            db.updateTaskStatus(ledger.task!.id, 'completed', 'successor result')
          }
          if (change === 'worker') {
            db.db
              .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'failed')")
              .run(ledger.dispatch!.id)
          }
          if (change === 'extra-active') {
            db.db.prepare("UPDATE tasks SET status = 'ready' WHERE id = ?").run(ledger.task!.id)
            db.createDispatchContext({
              taskId: ledger.task!.id,
              assigneeHandle: 'term_successor',
              creator: {
                kind: 'terminal',
                handle: coordinator.terminalHandle,
                paneKey: coordinator.paneKey
              },
              maxDepth: 3
            })
          }
          afterTakeover = JSON.stringify([
            db.getTask(ledger.task!.id),
            db.db
              .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ? ORDER BY rowid')
              .all(ledger.task!.id)
          ])
          writer.mockClear()
        }
        return result
      })
      expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
        'CLEANUP_SKIPPED_IDENTITY_CHANGED'
      )
      expect(writer).not.toHaveBeenCalled()
      expect(
        JSON.stringify([
          db.getTask(ledger.task!.id),
          db.db
            .prepare('SELECT * FROM dispatch_contexts WHERE task_id = ? ORDER BY rowid')
            .all(ledger.task!.id)
        ])
      ).toBe(afterTakeover)
    }
  )
  it('does not call the writer again when a retired ticket snapshot changed', () => {
    const ledger = submit(prepare())
    const original = ticket(ledger)
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe('RETIRED')
    db.db
      .prepare('UPDATE tasks SET result = ? WHERE id = ?')
      .run('successor audit', ledger.task!.id)
    const writer = vi.spyOn(db, 'updateTaskStatus')
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
      'CLEANUP_SKIPPED_IDENTITY_CHANGED'
    )
    expect(writer).not.toHaveBeenCalled()
    expect(db.getTask(ledger.task!.id)?.result).toBe('successor audit')
  })
  it('refuses any Worker or federated association, including terminal rows', () => {
    const ledger = submit(prepare())
    const original = ticket(ledger)
    db.db
      .prepare("INSERT INTO worker_dispatches (dispatch_id, state) VALUES (?, 'failed')")
      .run(ledger.dispatch!.id)
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
      'CLEANUP_SKIPPED_IDENTITY_CHANGED'
    )
    expect(db.getTask(ledger.task!.id)?.status).toBe('dispatched')
  })
  it('refuses another dispatch even when the original ledger had no dispatch', () => {
    const ledger = prepare()
    const original = ticket(ledger)
    submit(ledger)
    expect(retireSessionNativeOperation(original, 'revoked').status).toBe(
      'CLEANUP_SKIPPED_IDENTITY_CHANGED'
    )
    expect(db.getTask(ledger.task!.id)?.status).toBe('dispatched')
  })
  it('quarantines uncertain COMMIT and never retries the ticket', () => {
    const ledger = prepare()
    const original = ticket(ledger)
    const exec = db.db.exec.bind(db.db)
    const commitError = new Error('uncertain commit')
    vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') {
        exec(sql)
        throw commitError
      }
      return exec(sql)
    })
    const result = retireSessionNativeOperation(original, 'revoked')
    expect(result).toMatchObject({
      status: 'QUARANTINED',
      firstError: commitError,
      cleanupError: expect.any(Error)
    })
    expect(retireSessionNativeOperation(original, 'revoked')).toBe(result)
  })
  it('preserves writer failure and nested rollback failure together', () => {
    const ledger = prepare()
    const original = ticket(ledger)
    const exec = db.db.exec.bind(db.db)
    const writerError = new Error('nested writer release failed')
    const rollbackError = new Error('nested rollback failed')
    vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
      if (sql === 'RELEASE update_task_status') {
        throw writerError
      }
      if (sql === 'ROLLBACK TO update_task_status') {
        throw rollbackError
      }
      return exec(sql)
    })
    expect(retireSessionNativeOperation(original, 'revoked')).toMatchObject({
      status: 'QUARANTINED',
      firstError: { errors: [writerError, rollbackError] }
    })
  })
})
