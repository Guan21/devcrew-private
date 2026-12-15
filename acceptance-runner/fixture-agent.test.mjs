import test from 'node:test'
import assert from 'node:assert/strict'
import {
  fixtureAllowed,
  notifyActivity,
  parseDispatch,
  promptReader,
  runCoordinator,
  verifyReports,
  sendCompletion
} from './fixture-agent.mjs'

const host = {
  repository: 'Guan21/devcrew-private',
  runner: 'github-hosted',
  platform: 'Windows',
  background: '1',
  runId: '123'
}
const env = {
  ORCA_TERMINAL_HANDLE: 'term_worker',
  ORCA_PANE_KEY: 'test-pane',
  ORCA_AGENT_LAUNCH_TOKEN: 'test-only'
}
const tasks = [{ spec: 'Example HARNESS_CI_MAKE' }, { spec: 'Review HARNESS_CI_VERIFY' }]
test('announces only the local test terminal activity, never a raw dispatch prompt', async () => {
  const local = {
    ...env,
    ORCA_AGENT_HOOK_PORT: '12345',
    ORCA_AGENT_HOOK_TOKEN: 'synthetic',
    ORCA_AGENT_HOOK_ENV: 'test',
    ORCA_AGENT_HOOK_VERSION: '1',
    ORCA_WORKTREE_ID: 'wt_example',
    ORCA_TAB_ID: 'tab_example'
  }
  const seen = []
  const post = async (url, init) => {
    assert.equal(url, 'http://127.0.0.1:12345/hook/codex')
    assert.equal(init.redirect, 'error')
    const data = JSON.parse(init.body)
    assert.equal(data.paneKey, local.ORCA_PANE_KEY)
    assert(!data.payload.prompt?.includes('dcap_'))
    seen.push(data.payload.hook_event_name)
    return { ok: true }
  }
  for (const event of ['SessionStart', 'UserPromptSubmit']) {
    await notifyActivity(local, event, post)
  }
  await assert.rejects(
    notifyActivity({ ...local, ORCA_AGENT_HOOK_PORT: '12345@elsewhere' }, 'SessionStart', post)
  )
  await assert.rejects(notifyActivity(local, 'Stop', post))
  await assert.rejects(notifyActivity(local, 'SessionStart', async () => ({ ok: false })))
  assert.deepEqual(seen, ['SessionStart', 'UserPromptSubmit'])
})
const target = {
  worktree: 'identity:wt2:local:abc',
  digest: 'a'.repeat(64),
  content: JSON.stringify({ tasks })
}
const dispatch = [
  'You are working inside DevCrew, a multi-agent IDE. You are a dispatched worker.',
  "Your coordinator's terminal handle is: term_coordinator",
  'Your task ID is: task_1',
  '  orca orchestration send --from term_worker --dispatch-capability dcap_test --type worker_done --subject "<short>" --body "<body>" --task-id task_1 --dispatch-id ctx_1 --outcome succeeded',
  '=== TASK ===',
  tasks[0].spec
].join('\r')
test('requires a Windows hosted disposable runner and a real terminal context', () => {
  assert(fixtureAllowed(host, env, 'win32', 'x64'))
  for (const patch of [
    { GITHUB_RUN_ID: 'other' },
    { RUNNER_ENVIRONMENT: 'self-hosted' },
    { ORCA_AGENT_LAUNCH_TOKEN: '' },
    { ORCA_DISPOSABLE_NATIVE_UI: '0' },
    { ORCA_BACKGROUND_LAUNCH: '0' },
    { ORCA_CLI_CWD: 'ssh' }
  ]) {
    assert(!fixtureAllowed(host, { ...env, ...patch }, 'win32', 'x64'))
  }
  assert(!fixtureAllowed(host, env, 'linux', 'x64'))
  assert(!fixtureAllowed({ ...host, repository: 'other' }, env, 'win32', 'x64'))
})
test('requires bracketed paste and submit even when the stream splits every marker', () => {
  const events = []
  const read = promptReader(
    () => events.push('end'),
    (p) => events.push(p)
  )
  for (const c of `\x1b[200~${dispatch}\x1b[201~`) {
    read(c)
  }
  assert.deepEqual(events, ['end'])
  read('\r')
  read('\r')
  assert.deepEqual(events, ['end', dispatch])
})
test('rejects incomplete, unknown, duplicated or foreign dispatch records', () => {
  const data = parseDispatch(dispatch, env.ORCA_TERMINAL_HANDLE, target.content)
  assert.equal(data.role, 'MAKE')
  for (const wrong of [
    dispatch.replace('term_worker', 'term_other'),
    dispatch.replace('dcap_test', 'none'),
    dispatch.replace('task_1', 'task_2'),
    `${dispatch} extra`,
    dispatch + dispatch
  ]) {
    assert.throws(() => parseDispatch(wrong, env.ORCA_TERMINAL_HANDLE, target.content))
  }
  assert.throws(() =>
    promptReader(
      () => {},
      () => {}
    )('x'.repeat(131073))
  )
})
test('make waits and verification uses the review protocol without writing any raw fields', async () => {
  for (const [i, role] of ['MAKE', 'VERIFY'].entries()) {
    const data = parseDispatch(
      dispatch.replace(tasks[0].spec, tasks[i].spec),
      env.ORCA_TERMINAL_HANDLE,
      target.content
    )
    const events = []
    await sendCompletion(
      data,
      (s) => events.push(s),
      async () => events.push('release'),
      async (args) => {
        assert.equal(args[args.indexOf('--from') + 1], 'term_worker')
        assert.equal(args[args.indexOf('--type') + 1], 'worker_done')
        assert.equal(args[args.indexOf('--subject') + 1], i ? 'DEVCREW_PASS' : 'HARNESS_CI_MAKE')
        assert.equal(args[args.indexOf('--dispatch-capability') + 1], 'dcap_test')
        events.push('sent')
      }
    )
    assert.deepEqual(events, [
      ...(i ? [] : ['WAIT_RELEASE', 'release']),
      `SEND_${role}`,
      'sent',
      `${role}_DONE`
    ])
  }
})
const work = ['make', 'verify'].map((id, i) => ({
  id,
  taskId: `task_${i}`,
  dispatchId: `ctx_${i}`,
  state: 'succeeded'
}))
const proof = work.map(({ dispatchId }, i) => ({
  dispatchId,
  messageId: `msg_${i}`,
  modifiedFileCount: 0,
  summarySha256: 'd'.repeat(64)
}))
const result = {
  run: 'run_qa',
  worktree: target.worktree,
  digest: target.digest,
  executionDigest: 'b'.repeat(64),
  tasks: work
}
const summary = {
  ...result,
  version: 1,
  phase: 'completed',
  completed: 2,
  totalStarts: 2,
  totalEstimatedUsdCents: 60,
  testOutcome: 'not_evaluated',
  acceptance: 'not_evaluated',
  actualCost: 'unavailable'
}
const checked = { ...summary, source: 'rechecked_checkpoint', receipts: proof }
const imported = { ...summary, source: 'imported_receipt' }
test('refuses mismatched, unverified and non-redacted reports', async () => {
  for (const invalid of [
    { source: 'imported_receipt' },
    { completed: 1 },
    { digest: 'c'.repeat(64) },
    { receipts: [proof[0], proof[0]] },
    { tasks: work.toReversed() },
    { workerSummary: 'private' },
    { nested: { resumeDigest: 'secret' } },
    { message: 'HARNESS_CI_MAKE' },
    { acceptance: 'passed' }
  ]) {
    await assert.rejects(
      verifyReports(
        result,
        [],
        () => assert.fail(),
        async () => ({ ...checked, ...invalid })
      )
    )
  }
  await assert.rejects(
    verifyReports(
      result,
      [],
      () => {},
      async (args) => (args.includes('--receipt') ? { ...imported, receipts: proof } : checked)
    )
  )
})
test('coordinator publishes redacted run and completion receipts only after successful commands', async () => {
  for (const created of [{ run: { id: 'run_qa' } }, { runId: 'run_qa' }]) {
    const executionDigest = 'b'.repeat(64)
    const records = []
    const commands = []
    const process = async (args) => {
      commands.push(args)
      if (args[1] === 'run-create') {
        return created
      }
      if (args[1] === 'plan') {
        return { ...target, run: 'run_qa', executionDigest }
      }
      if (args[1] === 'report') {
        return args.includes('--receipt') ? imported : checked
      }
      return {
        run: 'run_qa',
        executionDigest,
        digest: target.digest,
        worktree: target.worktree,
        acceptance: 'not_evaluated',
        status: 'workers_succeeded',
        tasks: work,
        budget: { totalStarts: 2, totalEstimatedUsdCents: 60 },
        secret: 'test-only'
      }
    }
    await runCoordinator(
      target,
      () => {},
      (name, result) => records.push([name, result]),
      process
    )
    assert.deepEqual(
      commands.map((c) => c[1]),
      ['run-create', 'plan', 'connect', 'report', 'report']
    )
    assert.deepEqual(commands[3].slice(2), commands[1].slice(2))
    assert.deepEqual(commands[4].slice(2), [
      '--file',
      'blocks.json',
      '--receipt',
      'checked.json',
      '--json'
    ])
    assert.deepEqual(records, [
      ['run.json', { run: 'run_qa', executionDigest }],
      ['checked.json', checked],
      ['reports.json', { checkpoint: true, offline: true }],
      [
        'end.json',
        {
          status: 'workers_succeeded',
          totalStarts: 2,
          totalEstimatedUsdCents: 60,
          acceptance: 'not_evaluated',
          taskCount: 2
        }
      ]
    ])
    await assert.rejects(
      runCoordinator(
        target,
        () => {},
        () => {},
        async (args) =>
          args[1] === 'run-create'
            ? created
            : { ...target, run: 'run_qa', executionDigest, digest: 'f'.repeat(64) }
      )
    )
  }
})
