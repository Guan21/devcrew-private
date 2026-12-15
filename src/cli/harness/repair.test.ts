import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dispatch, type HandlerContext } from '../dispatch'

const dir = mkdtempSync(join(tmpdir(), 'devcrew-repair-'))
const file = join(dir, 'repair.json')
const run = 'run_repair'
const key = 'wt2:local:qa'
const worktree = `identity:${key}`
const log = vi.spyOn(console, 'log').mockImplementation(() => {})
beforeEach(() => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_coord')
  vi.stubEnv('ORCA_CLI_CWD', '')
})
afterEach(() => {
  vi.unstubAllEnvs()
  log.mockClear()
})
afterAll(() => {
  log.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

const repair = { spec: 'Fix only the implementation', retest: 'Rerun the same tests', maxRounds: 1 }
const manifest = {
  version: 1,
  name: 'Repair',
  goal: 'Example',
  repair,
  tasks: [
    { id: 'review', agent: 'claude', role: 'review', spec: 'Inspect again', dependsOn: ['test'] },
    { id: 'build', agent: 'codex', role: 'implement', spec: 'Build', dependsOn: [] },
    { id: 'test', agent: 'codex', role: 'test', spec: 'Test', dependsOn: ['build'] }
  ]
}
type Row = {
  id: string
  run_id: string
  spec: string
  task_title: string
  status: string
  deps: string
  result?: string
}
const evidence = 'private-marker never dispatch this as a task'
function fixture(verdicts: string[], fault = '', pauseAfter?: string) {
  const rows: Row[] = []
  const launches: string[] = []
  const messages: Record<string, unknown>[] = []
  let reviews = 0
  const call = vi.fn(async (method: string, p: Record<string, string>) => {
    let result
    switch (method) {
      case 'worktree.show':
        result = {
          worktree: {
            id: 'tree',
            identity: { executionHostId: 'local', instanceId: 'qa', key },
            hostId: 'local',
            isBare: false,
            isMainWorktree: false
          }
        }
        break
      case 'orchestration.runCurrent':
        result = { run: { id: run, legacy: 0, consumer_generation: 1 } }
        break
      case 'orchestration.gateList':
        result = { runId: run, count: 0, gates: [] }
        break
      case 'orchestration.workerList': {
        const workers = launches.map((_, i) => ({
          runId: run,
          taskId: `task_${i}`,
          dispatchId: `ctx_task_${i}`,
          dispatchStatus: 'completed',
          workerState: 'succeeded'
        }))
        result = { workers, page: { total: workers.length, hasMore: false, nextCursor: null } }
        break
      }
      case 'orchestration.taskList':
        if (fault === 'changedReview' && rows.length === 6) {
          rows[2].result = 'changed'
        }
        result = {
          runId: run,
          legacyReadOnly: false,
          count: rows.length,
          tasks: structuredClone(rows)
        }
        break
      case 'orchestration.taskCreate': {
        if (fault === 'partial' && rows.length === 4) {
          throw new Error(evidence)
        }
        const ready = !p.deps || rows.at(-1)?.status === 'completed'
        const row = {
          id: `task_${rows.length}`,
          run_id: run,
          spec: p.spec,
          task_title: p.taskTitle,
          status: ready ? 'ready' : 'pending',
          deps: p.deps ?? '[]'
        }
        rows.push(row)
        result = { task: row }
        break
      }
      case 'orchestration.workerStart': {
        const row = rows.find((r) => r.id === p.task)!
        expect(row.status).toBe('ready')
        launches.push(p.agent)
        row.status = fault === 'failed' ? 'failed' : 'completed'
        const dispatchId = `ctx_${row.id}`
        if (p.agent === 'claude' || pauseAfter) {
          const messageId = `msg_${row.id}`
          const subject = p.agent === 'claude' ? verdicts[reviews++] : 'done'
          const report = {
            provenance: 'worker_report',
            subject,
            outcome: 'succeeded',
            messageId,
            reportedBy: 'reviewer',
            completedBy: 'reviewer',
            filesModified: fault === 'edits' ? ['changed'] : [],
            body: fault === 'empty' ? ' ' : evidence
          }
          row.result = fault === 'missing' ? undefined : JSON.stringify(report)
          const payload = {
            dispatchId: fault === 'dispatch' ? 'ctx_wrong' : dispatchId,
            taskId: fault === 'task' ? 'task_wrong' : p.task,
            outcome: fault === 'outcome' ? 'failed' : 'succeeded',
            ...(fault === 'rejected' ? { _orcaLifecycleRejection: {} } : {})
          }
          messages.push({
            id: messageId,
            subject: fault === 'subject' ? 'DEVCREW_PASS' : subject,
            type: 'worker_done',
            from_handle: 'reviewer',
            to_handle: `run:${run}`,
            run_id: fault === 'run' ? 'run_wrong' : run,
            delivery_contract: 'current_delivery',
            body: evidence,
            payload: JSON.stringify(payload)
          })
        }
        const child = rows.find((r) => r.deps === JSON.stringify([p.task]))
        if (child) {
          child.status = 'ready'
        }
        result = { dispatchId, taskId: p.task, runId: run, state: 'ready' }
        break
      }
      case 'orchestration.workerShow': {
        const taskId = p.dispatch.slice(4)
        const agent = launches[Number(taskId.slice(5))]
        result = {
          dispatch: {
            id: p.dispatch,
            taskId,
            runId: run,
            status: 'completed',
            assigneeHandle: fault === 'sender' ? 'other' : 'reviewer'
          },
          worker: {
            dispatchId: p.dispatch,
            worktreeId: 'tree',
            state: 'succeeded',
            stage: 'settled',
            startOptions: { agent, worktree }
          },
          projection: {
            runId: run,
            taskId,
            dispatchId: p.dispatch,
            host: { kind: 'local' },
            workspace: { id: 'tree' },
            outcome: 'succeeded',
            attention: { categories: [], requiresAction: false }
          }
        }
        break
      }
      case 'orchestration.inbox': {
        expect(p.terminal).toBe(`run:${run}`)
        const entries = fault === 'duplicate' ? [...messages, ...messages] : messages
        result = { messages: entries, count: entries.length }
        break
      }
      default:
        throw new Error('Unexpected RPC')
    }
    return { id: '1', ok: true, _meta: { runtimeId: 'rt' }, result }
  })
  async function command(verb: string, approve?: string, extra: Record<string, string> = {}) {
    const flags = new Map(
      Object.entries({
        file,
        run,
        ...(pauseAfter
          ? { checkpoint: join(dir, `recover-${pauseAfter}`), 'pause-after': pauseAfter }
          : {}),
        ...(verb === 'apply' ? {} : { worktree }),
        ...(approve ? { approve } : {}),
        ...extra
      })
    )
    await dispatch(['harness', verb], {
      flags,
      cwd: dir,
      json: true,
      client: { call } as unknown as HandlerContext['client']
    })
    return JSON.parse(String(log.mock.calls.at(-1)?.[0])).result
  }
  async function execute(maxRounds = 1) {
    writeFileSync(file, JSON.stringify({ ...manifest, repair: { ...repair, maxRounds } }))
    const plan = await command('plan')
    return command('supervise', plan.executionDigest)
  }
  return { execute, rows, launches, call, command }
}

it('reports verified evidence only from a read-only checkpoint, with optional private detail', async () => {
  const f = fixture(['DEVCREW_REPAIR', 'DEVCREW_PASS'], '', '2')
  await f.execute()
  const s = await f.command('status')
  await f.command('resume', s.resumeDigest)
  f.call.mockClear()
  const report = await f.command('report')
  expect(report.source).toBe('rechecked_checkpoint')
  expect(report.repairRounds).toBe(1)
  expect(report.receipts).toHaveLength(6)
  expect(report.receipts[0]).toMatchObject({ messageId: 'msg_task_0', modifiedFileCount: 0 })
  expect(JSON.stringify(report)).not.toContain(evidence)
  expect(JSON.stringify(report)).not.toContain('resumeDigest')
  const details = await f.command('report', undefined, { evidence: 'details' })
  expect(details.receipts[1].workerSummary).toBe(evidence)
  expect(details.testOutcome).toBe('not_evaluated')
  f.rows[0].result = 'replaced'
  await expect(f.command('report')).rejects.toThrow()
  expect(
    f.call.mock.calls.every(([name]) =>
      [
        'worktree.show',
        'orchestration.runCurrent',
        'orchestration.taskList',
        'orchestration.gateList',
        'orchestration.workerShow',
        'orchestration.workerList',
        'orchestration.inbox'
      ].includes(name)
    )
  ).toBe(true)
})

it.each(['3', '4', '5'])(
  'keeps the repair budget and rechecks earlier reports after %s starts',
  async (count) => {
    const f = fixture(['DEVCREW_REPAIR', 'DEVCREW_PASS'], '', count)
    expect((await f.execute()).status).toBe('paused')
    const state = await f.command('status')
    expect(state.status).toBe('resumable')
    expect(f.launches).toHaveLength(Number(count))
    const result = await f.command('resume', state.resumeDigest)
    expect(result.status).toBe('workers_succeeded')
    expect(result.reviews.map((r: { verdict: string }) => r.verdict)).toEqual(['repair', 'pass'])
    expect(f.rows).toHaveLength(6)
    expect(f.launches).toHaveLength(6)
    expect((await f.command('status')).status).toBe('workers_succeeded')
  }
)

it('previews the worst-case launch count and binds the fix, retest and limit', async () => {
  const f = fixture([])
  writeFileSync(file, JSON.stringify(manifest))
  const plan = await f.command('plan')
  expect(plan.maxWorkerStarts).toBe(6)
  for (const patch of [{ maxRounds: 2 }, { spec: 'Other' }, { retest: 'Other' }]) {
    writeFileSync(file, JSON.stringify({ ...manifest, repair: { ...repair, ...patch } }))
    await expect(f.command('supervise', plan.executionDigest)).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
  expect(f.call).not.toHaveBeenCalled()
})
it('never silently drops the repair policy in manual apply', async () => {
  const f = fixture([])
  writeFileSync(file, JSON.stringify(manifest))
  const plan = await f.command('plan')
  await expect(f.command('apply', plan.digest)).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(f.call).not.toHaveBeenCalled()
})
it('finishes immediately on verified first pass', async () => {
  const f = fixture(['DEVCREW_PASS'])
  const r = await f.execute()
  expect(r.reviews.map((v: { verdict: string }) => v.verdict)).toEqual(['pass'])
  expect(f.launches).toHaveLength(3)
  expect(r.acceptance).toBe('not_evaluated')
})

it('budgets all repair rounds and pauses before staging an unaffordable fix', async () => {
  const f = fixture(['DEVCREW_REPAIR', 'DEVCREW_PASS'], '', '6')
  const limits = { estimate: { maxUsdCents: 70, usdCentsPerStart: { codex: 20, claude: 25 } } }
  writeFileSync(file, JSON.stringify({ ...manifest, limits }))
  const plan = await f.command('plan')
  expect(plan.budget.worstCaseEstimatedUsdCents).toBe(130)
  const first = await f.command('supervise', plan.executionDigest)
  expect(first).toMatchObject({
    status: 'paused',
    reason: 'estimate_limit',
    budget: { estimatedUsdCents: 65, remainingUsdCents: 5 }
  })
  expect(f.rows).toHaveLength(3)
  const state = await f.command('status')
  expect(state.next).toBe('repair')
  const final = await f.command('resume', state.resumeDigest)
  expect(final).toMatchObject({
    status: 'workers_succeeded',
    budget: { startsUsed: 3, totalStarts: 6, totalEstimatedUsdCents: 130 }
  })
  expect(f.rows).toHaveLength(6)
})
it.each([1, 2])(
  'appends %i new triples in strict order without forwarding worker text',
  async (n) => {
    const f = fixture([...Array(n).fill('DEVCREW_REPAIR'), 'DEVCREW_PASS'])
    const r = await f.execute(n)
    expect(r.tasks).toHaveLength(3 + 3 * n)
    expect(r.status).toBe('workers_succeeded')
    expect(r.acceptance).toBe('not_evaluated')
    expect(f.launches).toEqual(
      Array.from({ length: n + 1 }, () => ['codex', 'codex', 'claude']).flat()
    )
    expect(f.rows.slice(3).map((row) => row.spec)).toEqual(
      Array.from({ length: n }, () => [repair.spec, repair.retest, 'Inspect again']).flat()
    )
    f.rows.forEach((row, i) => expect(JSON.parse(row.deps)).toEqual(i ? [`task_${i - 1}`] : []))
    expect(JSON.stringify(r)).not.toContain(evidence)
  }
)
it('stops on a repeated defect at the approved cap', async () => {
  const f = fixture(['DEVCREW_REPAIR', 'DEVCREW_REPAIR'])
  await expect(f.execute()).rejects.toMatchObject({ data: { reason: 'repair_limit' } })
  expect(f.launches).toHaveLength(6)
})
it('stops before the next dispatch if a settled review is rewritten after staging', async () => {
  const f = fixture(['DEVCREW_REPAIR', 'DEVCREW_PASS'], 'changedReview')
  await expect(f.execute()).rejects.toMatchObject({ data: { reason: 'review_changed' } })
  expect(f.rows).toHaveLength(6)
  expect(f.launches).toHaveLength(3)
})
it.each([
  'dispatch',
  'task',
  'run',
  'sender',
  'subject',
  'edits',
  'outcome',
  'missing',
  'empty',
  'rejected',
  'duplicate',
  'invalid',
  'failed'
])('cannot repair with %s', async (fault) => {
  const f = fixture([fault === 'invalid' ? 'DEVCREW_REPAIR extra' : 'DEVCREW_REPAIR'], fault)
  const error = await f.execute().catch((e) => e)
  expect(error.code).toBe('harness_supervision_paused')
  expect(JSON.stringify(error.data)).not.toContain(evidence)
  expect(f.rows).toHaveLength(3)
  expect(f.launches).toHaveLength(fault === 'failed' ? 1 : 3)
})
it('retains partial repair task IDs without retry or launching an incomplete round', async () => {
  const f = fixture(['DEVCREW_REPAIR'], 'partial')
  const error = await f.execute().catch((e) => e)
  expect(error.code).toBe('harness_staging_incomplete')
  expect(Object.values(error.data.created)).toContain('task_3')
  expect(f.launches).toHaveLength(3)
  expect(f.rows).toHaveLength(4)
  expect(JSON.stringify(error.data)).not.toContain(evidence)
})
