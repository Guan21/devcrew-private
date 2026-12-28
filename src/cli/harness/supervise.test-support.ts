import type { HarnessPulse } from '../../shared/harness/control'
import { afterAll, afterEach, beforeEach, expect, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dispatch, type HandlerContext } from '../dispatch'
import { RuntimeClientError } from '../runtime/types'

export const root = mkdtempSync(join(tmpdir(), 'devcrew-supervise-'))
const file = join(root, 'plan.json')
const key = 'wt2:local:84bf010b-1ad9-4204-ab69-887398121f5a'
export const target = { file, run: 'run_qa', worktree: `identity:${key}` }
export const source = {
  version: 1,
  name: 'qa',
  goal: 'example',
  tasks: [
    { id: 'make', role: 'implement', agent: 'codex', spec: 'Build', dependsOn: [] },
    { id: 'test', role: 'test', agent: 'codex', spec: 'Test', dependsOn: [] },
    { id: 'verify', role: 'review', agent: 'claude', spec: 'Review', dependsOn: ['make', 'test'] }
  ]
}
writeFileSync(file, JSON.stringify(source))
const log = vi.spyOn(console, 'log').mockImplementation(() => {})
beforeEach(() => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  vi.stubEnv('ORCA_CLI_CWD', '')
})
afterEach(() => {
  log.mockClear()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})
afterAll(() => {
  log.mockRestore()
  rmSync(root, { recursive: true, force: true })
})

type Row = {
  id: string
  run_id: string
  task_title: string
  spec: string
  status: string
  deps: string
  result?: string
  dispatch_id?: string
}
export function fixture(control?: (input: HarnessPulse) => string) {
  const rows: Row[] = []
  const launches: string[] = []
  const messages: unknown[] = []
  const run = { id: target.run, legacy: 0, consumer_generation: 1 }
  const opts = {
    studio: false,
    wrongModel: false,
    oldHost: false,
    settle: true,
    gate: false,
    human: false,
    drift: false,
    stageDrift: false,
    restart: false,
    lateGate: false,
    lateDuplicate: false,
    invalidObservation: false,
    contradictory: false,
    fastFailure: false,
    foreignHost: false,
    failed: false,
    unconfirmed: false,
    wrongProof: false,
    unknown: false,
    changeSpec: false,
    remote: false,
    duplicate: false,
    partial: false
  }
  const call = vi.fn(async (method: string, p: Record<string, string>) => {
    let result
    switch (method) {
      case 'orchestration.harnessPulse': {
        const pulse = p as unknown as HarnessPulse
        result = {
          sessionId: pulse.sessionId,
          seq: pulse.seq,
          command: control?.(pulse),
          ...(opts.studio && !opts.oldHost ? { studioDigest: pulse.target.studioDigest } : {})
        }
        break
      }
      case 'worktree.show':
        result = {
          worktree: {
            id: 'repo::tree',
            path: realpathSync.native(root),
            identity: { executionHostId: 'local', instanceId: key.slice(10), key },
            hostId: opts.remote ? 'ssh:test' : 'local',
            isMainWorktree: false,
            isBare: false
          }
        }
        break
      case 'orchestration.runCurrent':
        result = {
          run: {
            ...run,
            consumer_generation:
              (opts.drift && launches.length) || (opts.stageDrift && rows.length) ? 2 : 1
          }
        }
        break
      case 'orchestration.gateList': {
        const gates = opts.gate && launches.length ? [{ status: 'pending' }] : []
        result = { runId: run.id, count: gates.length, gates }
        break
      }
      case 'orchestration.taskList': {
        const tasks = rows.map((row) => ({ ...row, spec: opts.changeSpec ? 'modified' : row.spec }))
        result = { runId: run.id, legacyReadOnly: false, count: tasks.length, tasks }
        break
      }
      case 'orchestration.workerList': {
        expect(p.run).toBe(run.id)
        const workers = launches.map((taskId) => ({
          runId: run.id,
          taskId,
          dispatchId: `ctx_${taskId}`,
          workerState: opts.settle ? 'succeeded' : 'ready',
          dispatchStatus: opts.settle ? 'completed' : 'dispatched'
        }))
        if (opts.duplicate) {
          workers.push(workers[0])
        }
        result = {
          workers,
          page: { total: workers.length, hasMore: opts.partial, nextCursor: null }
        }
        break
      }
      case 'orchestration.inbox':
        result = { messages, count: messages.length }
        break
      case 'orchestration.taskCreate': {
        const row = {
          id: `task_${rows.length}`,
          run_id: run.id,
          task_title: p.taskTitle,
          spec: p.spec,
          deps: p.deps ?? '[]',
          status: p.deps ? 'pending' : 'ready'
        }
        rows.push(row)
        result = { task: row }
        break
      }
      case 'orchestration.workerStart': {
        expect(p.worktree).toBe(target.worktree)
        expect(p.run).toBe(run.id)
        expect(p.from).toBe('term_qa')
        const row = rows.find((r) => r.id === p.task)!
        expect(row.status).toBe('ready')
        launches.push(row.id)
        if (opts.unknown) {
          throw new RuntimeClientError('runtime_timeout', 'sensitive', {
            orchestrationRequestId: '3cf176bb-cbf1-4169-98ee-7771d20a7fea',
            retryCommand: ['sensitive']
          })
        }
        const id = `ctx_${p.task}`
        row.status = 'dispatched'
        row.dispatch_id = id
        if (opts.settle) {
          row.status = opts.failed ? 'failed' : 'completed'
          const messageId = `msg_${row.id}`
          const report = {
            subject: 'done',
            body: 'proof',
            filesModified: ['example'],
            outcome: 'succeeded'
          }
          row.result = JSON.stringify({
            ...report,
            messageId,
            provenance: 'worker_report',
            reportedBy: 'worker',
            completedBy: 'worker'
          })
          messages.push({
            ...report,
            id: messageId,
            type: 'worker_done',
            from_handle: 'worker',
            to_handle: `run:${run.id}`,
            run_id: run.id,
            delivery_contract: 'current_delivery',
            payload: JSON.stringify({ ...report, dispatchId: id, taskId: row.id })
          })
          delete row.dispatch_id
          if (opts.studio) {
            const next = rows[launches.length]
            if (next) {
              next.status = 'ready'
            }
          } else if (
            rows[2].status === 'pending' &&
            rows.slice(0, 2).every((r) => r.status === 'completed')
          ) {
            rows[2].status = 'ready'
          }
        }
        result = {
          dispatchId: id,
          taskId: p.task,
          runId: run.id,
          state: 'ready',
          ...(opts.fastFailure ? { workerOutcome: 'failed' } : {})
        }
        break
      }
      case 'orchestration.workerShow': {
        if (opts.lateGate) {
          opts.gate = true
        }
        if (opts.lateDuplicate) {
          opts.duplicate = true
        }
        const taskId = p.dispatch.slice(4)
        const ids = { taskId, runId: run.id, dispatchId: p.dispatch }
        const choice = { agent: 'codex', model: 'approved' }
        result = {
          dispatch: {
            id: p.dispatch,
            assigneeHandle: 'worker',
            taskId: opts.wrongProof ? 'task_unrelated' : taskId,
            runId: run.id,
            status: opts.settle ? 'completed' : 'dispatched'
          },
          worker: {
            ...(opts.studio
              ? {
                  modelEvidence: {
                    ...choice,
                    model: opts.wrongModel ? 'wrong' : 'approved',
                    dispatchId: p.dispatch,
                    source: 'codex_app_server',
                    turnId: `private-turn-${taskId}`,
                    outputTokens: 7
                  }
                }
              : {}),
            dispatchId: p.dispatch,
            state: opts.settle && !opts.unconfirmed ? 'succeeded' : 'ready',
            stage: opts.settle ? 'settled' : 'input_accepted',
            worktreeId: 'repo::tree',
            startOptions: {
              worktree: target.worktree,
              ...(opts.studio ? { launch: { requested: choice, effective: choice } } : {}),
              agent: !opts.studio && taskId === 'task_2' ? 'claude' : 'codex'
            }
          },
          observation: {
            status: opts.invalidObservation ? 'identity_changed' : opts.settle ? 'exited' : 'live',
            exactWorker: !opts.invalidObservation,
            agentWait: opts.human ? { reason: 'input' } : null
          },
          projection: {
            ...ids,
            host: { kind: opts.foreignHost ? 'remote' : 'local' },
            workspace: { id: 'repo::tree' },
            outcome: opts.contradictory ? 'failed' : opts.settle ? 'succeeded' : 'in_progress',
            liveness: { verdict: opts.settle ? 'exited' : 'live' },
            attention: { categories: [], requiresAction: false }
          }
        }
        break
      }
      default:
        throw new Error(method)
    }
    return {
      id: '1',
      ok: true,
      _meta: { runtimeId: opts.restart && rows.length ? 'changed' : 'runtime' },
      result
    }
  })
  return { client: { call } as unknown as HandlerContext['client'], opts, call, launches, rows }
}

export async function cli(
  verb: string,
  flags: Record<string, string>,
  f: ReturnType<typeof fixture>
) {
  await dispatch(['harness', verb], {
    json: true,
    cwd: root,
    flags: new Map(Object.entries(flags)),
    client: f.client
  })
  return JSON.parse(String(log.mock.calls.at(-1)?.[0])).result
}
