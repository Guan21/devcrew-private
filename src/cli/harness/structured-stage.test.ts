import { createHash } from 'node:crypto'
import { linkSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { HarnessPulse } from '../../shared/harness/control'
import { candidateFileDigest } from '../../shared/harness/studio/worktree-input'
import { cli, fixture, root, source, target } from './supervise.test-support'
import type { Observation } from './worker-proof'
import type { Inbox } from './repair'

const candidate = join(root, 'orders.mjs')
const hash = createHash('sha256').update('fixed').digest('hex')

function serial(control?: (p: HarnessPulse) => string) {
  const f = fixture(control)
  const state = { missingMessage: false, reuse: false }
  writeFileSync(candidate, 'fixed')
  const handle = (id: string) => (state.reuse ? 'structworker_shared' : `structworker_${id}`)
  const report = (id: string) => ({
    body: `Candidate ${hash}`,
    filesModified: id === 'task_0' ? ['orders.mjs'] : []
  })
  const dir = mkdtempSync(join(root, 'serial-'))
  const flags = { ...target, file: join(dir, 'plan.json'), checkpoint: join(dir, 'checkpoint') }
  const tasks = source.tasks.map((task, index) => ({
    ...task,
    agent: 'codex',
    dependsOn: index ? [source.tasks[index - 1].id] : []
  }))
  writeFileSync(
    flags.file,
    JSON.stringify({ ...source, tasks, limits: { maxStarts: 1, maxMinutes: 10 } })
  )
  const original = f.call.getMockImplementation()!
  f.call.mockImplementation(async (method, params) => {
    const reply = await original(method, params)
    if (method === 'orchestration.workerStart' && f.opts.settle) {
      const row = f.rows[f.launches.length - 1]
      row.result = JSON.stringify({
        ...JSON.parse(row.result!),
        ...report(row.id),
        completedBy: handle(row.id),
        reportedBy: handle(row.id)
      })
      if (f.launches.length < tasks.length) {
        f.rows[f.launches.length].status = 'ready'
      }
    }
    if (method === 'orchestration.inbox') {
      const inbox = reply.result as unknown as Inbox
      for (const message of inbox.messages) {
        const payload = JSON.parse(message.payload)
        message.body = report(payload.taskId).body
        message.from_handle = handle(payload.taskId)
        message.payload = JSON.stringify({ ...payload, ...report(payload.taskId) })
      }
      if (state.missingMessage) {
        inbox.messages = []
        inbox.count = 0
      }
    }
    if (method === 'orchestration.workerShow') {
      const observed = reply.result as unknown as Observation
      observed.worker.runtimeEpoch = 'runtime'
      const { taskId, runId, id: dispatchId } = observed.dispatch
      observed.worker.agentTerminalHandle = handle(taskId)
      observed.dispatch.assigneeHandle = handle(taskId)
      observed.worker.startOptions.agent = 'codex'
      observed.worker.startOptions.mode = { mode: 'structured' }
      if (f.opts.settle) {
        observed.worker.completionEvidence = {
          source: 'worker_report',
          runId,
          taskId,
          dispatchId,
          messageId: `msg_${taskId}`
        }
        observed.worker.modelEvidence = {
          source: 'codex_app_server',
          agent: 'codex',
          model: 'verified',
          turnId: `turn_${taskId}`,
          outputTokens: 20,
          dispatchId
        }
        observed.projection.liveness = { verdict: 'unverifiable', reason: 'missing_status' }
        observed.projection.attention = {
          requiresAction: true,
          categories: ['unverifiable', 'root_completion']
        }
      }
      if (f.opts.human) {
        observed.projection.attention = { requiresAction: true, categories: ['approval'] }
        observed.observation!.agentWait = null
      }
    }
    return reply
  })
  return { f, flags, state }
}

it('only hashes stable regular files inside the selected local worktree', () => {
  const path = realpathSync.native(mkdtempSync(join(root, 'paths-')))
  const outside = realpathSync.native(mkdtempSync(join(root, 'outside-')))
  writeFileSync(join(outside, 'file'), 'fixed')
  linkSync(join(outside, 'file'), join(path, 'alias'))
  symlinkSync(outside, join(path, 'redirect'), 'junction')
  for (const unsafe of [
    '../file',
    '/file',
    './file',
    'file:secret',
    'redirect/file',
    'alias',
    '.git/config',
    'NUL.txt',
    'C:/file'
  ]) {
    expect(() => candidateFileDigest(path, unsafe)).toThrow()
  }
})

it('keeps a verified human approval bound to the original active dispatch with no new starts', async () => {
  vi.useFakeTimers()
  const pulses: HarnessPulse[] = []
  const { f, flags } = serial((p) => {
    pulses.push(structuredClone(p))
    return p.phase === 'ready' ? 'start' : 'wait'
  })
  f.opts.settle = false
  f.opts.human = true
  const { digest } = await cli('plan', flags, f)
  const result = cli('connect', { ...flags, digest }, f).catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(4000)
  const blocked = pulses.find((p) => p.phase === 'blocked')
  expect(blocked).toMatchObject({
    attention: 'approval',
    attentionTaskId: 'task_0'
  })
  expect(blocked?.tasks[0]).toMatchObject({ state: 'running', dispatchId: 'ctx_task_0' })
  expect(blocked?.resumeDigest).toBeUndefined()
  f.opts.drift = true
  await vi.advanceTimersByTimeAsync(3000)
  expect(await result).toBeInstanceOf(Error)
  expect(f.launches).toEqual(['task_0'])
})

it('refuses structured success without the matching worker_done before the next approval', async () => {
  const { f, flags, state } = serial()
  state.missingMessage = true
  const { executionDigest } = await cli('plan', flags, f)
  await expect(cli('supervise', { ...flags, approve: executionDigest }, f)).rejects.toMatchObject({
    data: { reason: 'review_message' }
  })
  expect(f.launches).toEqual(['task_0'])
})

it('pins the structured candidate across three distinct one-start approvals and verifies reports', async () => {
  const { f, flags } = serial()
  const { executionDigest } = await cli('plan', flags, f)
  const first = await cli('supervise', { ...flags, approve: executionDigest }, f)
  expect(first).toMatchObject({
    status: 'paused',
    reason: 'start_limit',
    next: 'test',
    modifiedFiles: ['orders.mjs']
  })
  const { resumeDigest } = await cli('status', flags, f)
  writeFileSync(candidate, 'changed')
  await expect(cli('resume', { ...flags, approve: resumeDigest }, f)).rejects.toMatchObject({
    data: { reason: 'candidate_changed' }
  })
  expect(f.launches).toEqual(['task_0'])
  writeFileSync(candidate, 'fixed')
  const second = await cli('resume', { ...flags, approve: resumeDigest }, f)
  expect(second).toMatchObject({ status: 'paused', reason: 'start_limit', next: 'verify' })
  const final = await cli(
    'resume',
    { ...flags, approve: (await cli('status', flags, f)).resumeDigest },
    f
  )
  expect(final).toMatchObject({ status: 'workers_succeeded', acceptance: 'not_evaluated' })
  expect(final.modelEvidence).toHaveLength(3)
  expect(f.launches).toEqual(['task_0', 'task_1', 'task_2'])
  const report = await cli('report', flags, f)
  expect(report.modelEvidence).toEqual(final.modelEvidence)
  expect(report.receipts).toHaveLength(3)
  expect(JSON.stringify(report)).not.toContain('turn_task')
})

it('rejects a second assignment to the same structured agent', async () => {
  const { f, flags, state } = serial()
  state.reuse = true
  const { executionDigest } = await cli('plan', flags, f)
  await cli('supervise', { ...flags, approve: executionDigest }, f)
  const { resumeDigest } = await cli('status', flags, f)
  await expect(cli('resume', { ...flags, approve: resumeDigest }, f)).rejects.toMatchObject({
    data: { reason: 'reused_worker' }
  })
  expect(f.launches).toEqual(['task_0', 'task_1'])
})
