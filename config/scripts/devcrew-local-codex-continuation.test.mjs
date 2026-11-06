import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { automaticDiagnosis, selectContinuation } from './devcrew-local-codex-continuation.mjs'
import { parseTrustedTask, selectPendingTasks } from './devcrew-local-codex-worker.mjs'
import { executeJournaledTask } from './devcrew-local-codex-journal.mjs'
import { diagnoseCompletedTask } from './devcrew-local-codex-recovery.mjs'
import { readReport } from './devcrew-local-codex-runtime.mjs'
import { pollWorker } from './devcrew-local-codex-watch.mjs'

const workerSha = 'b'.repeat(40)
const base = {
  id: 'first-task',
  branch: 'review/continuation',
  sha: 'a'.repeat(40),
  workerSha,
  mode: 'qa',
  goal: 'Inspect only the explicitly pinned source boundary.'
}
const owner = (body, id = 1) => ({
  id,
  body,
  user: { login: 'Guan21' },
  author_association: 'OWNER'
})
const queued = (task, id = 1) => owner(`DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(task)}`, id)
const roots = []
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })))
function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'worker-continuation-'))
  roots.push(root)
  return root
}
const report = (task, passed = true) => ({
  version: 2,
  id: task.id,
  sha: task.sha,
  workerSha,
  task: JSON.stringify(task),
  passed,
  published: true,
  steps: [{ name: 'vitest', passed }]
})
const complete = (home, task, passed = true) =>
  executeJournaledTask(home, task, workerSha, async () => report(task, passed))

describe('bounded Owner-authorized continuation', () => {
  it.each(['deferred', 'full'])(
    'resolves a local recovery only for an originally %s failure',
    async (kind) => {
      const home = temporary()
      const failed = {
        ...base,
        id: 'failed-local-source',
        onFailure: 'diagnose',
        ...(kind === 'deferred'
          ? { typecheck: 'deferred', publish: false, files: ['src/shared/example.ts'] }
          : {})
      }
      const recovery = {
        ...base,
        id: 'local-authorized-recovery',
        typecheck: 'deferred',
        publish: false,
        files: ['src/shared/example.ts'],
        after: { taskId: failed.id, result: 'FAIL' }
      }
      const diagnostic = automaticDiagnosis(failed)
      await complete(home, failed, false)
      await complete(home, diagnostic)
      const recovered = {
        ...report(recovery, false),
        outcome: 'LOCAL_READY',
        validation: 'pending',
        localChecksPassed: true,
        steps: [{ name: 'lint-0', passed: true }],
        codex: { headSha: recovery.sha, successfulCommands: 1 },
        localValidation: {
          root: home,
          tree: 'c'.repeat(40),
          fingerprint: 'd'.repeat(64),
          paths: recovery.files
        }
      }
      await executeJournaledTask(home, recovery, workerSha, async () => recovered)
      expect(
        selectContinuation(
          home,
          [failed, recovery],
          new Set([failed.id, diagnostic.id, recovery.id]),
          workerSha
        )
      ).toEqual({
        reason: kind === 'deferred' ? null : 'failure-needs-decision'
      })
      expect(readReport(join(home, 'reports', `${failed.id}.json`)).passed).toBe(false)
    }
  )
  it('releases only explicitly local continuations from LOCAL_READY and never diagnoses it as failure', async () => {
    const home = temporary()
    const task = {
      ...base,
      typecheck: 'deferred',
      publish: false,
      files: ['src/shared/example.ts'],
      onFailure: 'diagnose'
    }
    const terminal = {
      ...report(task, false),
      steps: [{ name: 'lint-0', passed: true }],
      outcome: 'LOCAL_READY',
      validation: 'pending',
      localChecksPassed: true,
      codex: { headSha: task.sha, successfulCommands: 1 },
      localValidation: {
        root: home,
        tree: 'c'.repeat(40),
        fingerprint: 'd'.repeat(64),
        paths: task.files
      }
    }
    await executeJournaledTask(home, task, workerSha, async () => terminal)
    const fullPass = { ...base, id: 'full-pass-child', after: { taskId: task.id, result: 'PASS' } }
    const fullFail = { ...base, id: 'full-fail-child', after: { taskId: task.id, result: 'FAIL' } }
    const local = { ...task, id: 'local-child', after: { taskId: task.id, result: 'LOCAL_READY' } }
    expect(
      selectContinuation(home, [task, fullPass, fullFail], new Set([task.id]), workerSha)
    ).toEqual({ reason: null })
    expect(
      selectContinuation(home, [task, fullPass, fullFail, local], new Set([task.id]), workerSha)
        .task
    ).toEqual(local)
    expect(() => diagnoseCompletedTask(home, task.id, task.sha)).toThrow(/failed source/)
    expect(() =>
      parseTrustedTask(queued({ ...fullPass, after: { taskId: task.id, result: 'LOCAL_READY' } }))
    ).toThrow()
  })
  it.each([
    { after: null },
    { after: [] },
    { after: { taskId: 'other-task', result: 'ANY' } },
    { after: { taskId: 'first-task', result: 'PASS' } },
    { after: { taskId: ['other-task'], result: 'PASS' } },
    { after: { taskId: 'other-task', result: 'PASS', extra: true } },
    { after: { taskId: 'other-task', result: 'PASS' }, workerSha: undefined },
    { onFailure: 'repair' },
    { onFailure: 'diagnose', workerSha: undefined },
    { onFailure: 'diagnose', mode: 'diagnose', targetTaskId: 'other-task' }
  ])('refuses malformed or unbound policy: %j', (extra) => {
    expect(() => parseTrustedTask(queued({ ...base, ...extra }))).toThrow()
  })
  it('accepts explicit policies only through the existing trusted envelope', () => {
    const task = { ...base, onFailure: 'diagnose', after: { taskId: 'prior-task', result: 'PASS' } }
    expect(parseTrustedTask(queued(task))).toEqual(task)
    expect(parseTrustedTask({ ...queued(task), user: { login: 'other' } })).toBeNull()
  })
  it('waits for durable parent evidence even when selecting a specific task ID', async () => {
    const home = temporary()
    const next = { ...base, id: 'next-task', after: { taskId: base.id, result: 'PASS' } }
    expect(selectContinuation(home, [next, base], new Set(), workerSha, false, next.id)).toEqual({
      reason: 'waiting-dependency'
    })
    await complete(home, base)
    expect(selectContinuation(home, [next, base], new Set([base.id]), workerSha).task).toEqual(next)
    expect(() =>
      selectContinuation(
        home,
        [next, { ...base, goal: 'Edited task identity.' }],
        new Set([base.id]),
        workerSha
      )
    ).toThrow('matching durable')
  })
  it('skips a nonmatching branch without claiming or replaying it', async () => {
    const home = temporary()
    await complete(home, base, false)
    const next = { ...base, id: 'next-task', after: { taskId: base.id, result: 'PASS' } }
    expect(selectContinuation(home, [base, next], new Set([base.id]), workerSha)).toEqual({
      reason: null
    })
  })
  it('leaves old revision dependencies untouched when the adopted Worker advances', async () => {
    const home = temporary()
    await complete(home, base, false)
    const oldFollowup = { ...base, id: 'old-followup', after: { taskId: base.id, result: 'PASS' } }
    const next = { ...base, id: 'new-revision-task', workerSha: 'c'.repeat(40) }
    expect(
      selectContinuation(home, [base, oldFollowup, next], new Set([base.id]), next.workerSha)
    ).toEqual({ task: next })
  })
  it.each(['missing', 'worker', 'cycle'])('blocks invalid dependency graph: %s', (kind) => {
    const home = temporary()
    const next = { ...base, id: 'next-task', after: { taskId: base.id, result: 'PASS' } }
    const parent =
      kind === 'worker'
        ? { ...base, workerSha: 'c'.repeat(40) }
        : kind === 'cycle'
          ? { ...base, after: { taskId: next.id, result: 'PASS' } }
          : null
    expect(() =>
      selectContinuation(home, [next, ...(parent ? [parent] : [])], new Set(), workerSha)
    ).toThrow()
  })
  it('does not consume remote-only receipts or undelivered local evidence', async () => {
    const home = temporary()
    const next = { ...base, id: 'next-task', after: { taskId: base.id, result: 'PASS' } }
    expect(() => selectContinuation(home, [base, next], new Set([base.id]), workerSha)).toThrow()
    await executeJournaledTask(home, base, workerSha, async () => ({
      ...report(base),
      published: false
    }))
    expect(() =>
      selectContinuation(home, [base, next], new Set([base.id]), workerSha, true)
    ).toThrow('delivered')
  })
  it('diagnoses once, preserves unknown and requests a decision without replay', async () => {
    const home = temporary()
    const task = { ...base, onFailure: 'diagnose' }
    await complete(home, task, false)
    const done = new Set([task.id])
    const diagnostic = selectContinuation(home, [task], done, workerSha).task
    expect(diagnostic).toEqual(automaticDiagnosis(task))
    expect(diagnostic.mode).toBe('diagnose')
    expect(diagnostic.targetTaskId).toBe(task.id)
    await complete(home, diagnostic)
    done.add(diagnostic.id)
    expect(selectContinuation(home, [task], done, workerSha)).toEqual({
      reason: 'failure-needs-decision'
    })
  })
  it('does not retry a failed automatic diagnostic or exceed the dependency depth budget', async () => {
    const home = temporary()
    const task = { ...base, onFailure: 'diagnose' }
    const diagnostic = automaticDiagnosis(task)
    await complete(home, task, false)
    await complete(home, diagnostic, false)
    expect(selectContinuation(home, [task], new Set([task.id, diagnostic.id]), workerSha)).toEqual({
      reason: 'continuation-diagnosis-failed'
    })
    const chain = [base]
    for (let i = 1; i <= 32; i++) {
      chain.push({
        ...base,
        id: `depth-task-${i}`,
        after: { taskId: chain.at(-1).id, result: 'PASS' }
      })
    }
    expect(() => selectContinuation(home, chain, new Set(), workerSha)).toThrow('over budget')
  })
  it.each(['pending', 'failed', 'passed'])(
    'enforces a %s diagnosis before an explicitly selected FAIL follow-up',
    async (state) => {
      const home = temporary()
      const task = { ...base, onFailure: 'diagnose' }
      const next = { ...base, id: 'selected-fix', after: { taskId: task.id, result: 'FAIL' } }
      const diagnostic = automaticDiagnosis(task)
      await complete(home, task, false)
      const done = new Set([task.id])
      if (state !== 'pending') {
        await complete(home, diagnostic, state === 'passed')
        done.add(diagnostic.id)
      }
      expect(selectContinuation(home, [task, next], done, workerSha, true, next.id)).toEqual(
        state === 'passed'
          ? { task: next }
          : {
              reason: state === 'pending' ? 'waiting-dependency' : 'continuation-diagnosis-failed'
            }
      )
      if (state === 'pending') {
        expect(selectContinuation(home, [task, next], done, workerSha, true)).toEqual({
          task: diagnostic
        })
      }
      expect(readReport(join(home, 'reports', `${task.id}.json`)).passed).toBe(false)
    }
  )
  it.each(['undelivered', 'mismatched', 'queue-conflict'])(
    'blocks a selected FAIL follow-up on %s diagnosis evidence',
    async (state) => {
      const home = temporary()
      const task = { ...base, onFailure: 'diagnose' }
      const next = { ...base, id: 'selected-fix', after: { taskId: task.id, result: 'FAIL' } }
      const diagnostic = automaticDiagnosis(task)
      await complete(home, task, false)
      const stored =
        state === 'mismatched' ? { ...diagnostic, goal: 'Edited diagnosis.' } : diagnostic
      await executeJournaledTask(home, stored, workerSha, async () => ({
        ...report(stored),
        published: state !== 'undelivered'
      }))
      const tasks = [task, next, ...(state === 'queue-conflict' ? [diagnostic] : [])]
      expect(() =>
        selectContinuation(home, tasks, new Set([task.id, diagnostic.id]), workerSha, true, next.id)
      ).toThrow()
    }
  )
  it('preserves unrelated explicitly selected tasks while an automatic diagnosis is pending', async () => {
    const home = temporary()
    const task = { ...base, onFailure: 'diagnose' }
    const other = { ...base, id: 'unrelated-task' }
    await complete(home, task, false)
    expect(
      selectContinuation(home, [task, other], new Set([task.id]), workerSha, true, other.id)
    ).toEqual({ task: other })
  })
  it('executes a real journaled sequence across polls, pause/resume and restart', async () => {
    const root = temporary()
    const home = join(root, 'journal')
    mkdirSync(home)
    const first = { ...base, onFailure: 'diagnose' }
    const fix = {
      ...base,
      id: 'authorized-fix',
      mode: 'repair',
      after: { taskId: first.id, result: 'FAIL' }
    }
    const qa = { ...base, id: 'follow-up-qa', after: { taskId: fix.id, result: 'PASS' } }
    const comments = [queued(first), queued(fix, 2), queued(qa, 3)]
    const calls = []
    const input = {
      root,
      home,
      options: { workerSha, publish: false },
      parseTask: parseTrustedTask,
      selectTasks: selectPendingTasks,
      command: async (bin, args) =>
        bin === 'gh' ? JSON.stringify([comments]) : args.includes('rev-parse') ? workerSha : '',
      runTask: async (_, task) => {
        calls.push(task.id)
        const result = report(task, task.id !== first.id)
        if (task.mode === 'diagnose') {
          result.diagnosis = diagnoseCompletedTask(home, task.targetTaskId, task.sha)
        }
        return result
      }
    }
    expect(await pollWorker({ ...input, options: { ...input.options, taskId: fix.id } })).toEqual({
      blocked: true
    })
    expect(calls).toHaveLength(0)
    await pollWorker(input)
    await pollWorker({ ...input })
    expect(calls).toEqual([first.id, automaticDiagnosis(first).id])
    comments.push(
      owner(`DEVCREW_LOCAL_CODEX_CONTROL_V1\n${JSON.stringify({ action: 'pause', workerSha })}`, 4)
    )
    expect(await pollWorker({ ...input })).toEqual({ paused: true })
    expect(calls).toHaveLength(2)
    comments.push(
      owner(`DEVCREW_LOCAL_CODEX_CONTROL_V1\n${JSON.stringify({ action: 'resume', workerSha })}`, 5)
    )
    await pollWorker({ ...input })
    await pollWorker({ ...input })
    await pollWorker({ ...input })
    expect(calls).toEqual([first.id, automaticDiagnosis(first).id, fix.id, qa.id])
    expect(readReport(join(home, 'reports', `${first.id}.json`)).passed).toBe(false)
    expect(
      readReport(join(home, 'reports', `${automaticDiagnosis(first).id}.json`)).diagnosis.steps[0]
        .process.failureKind
    ).toBe('unknown')
  })
})
