import { existsSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { runtimeFault } from './harness-checks.mjs'

function requireValid(ok) {
  if (!ok) {
    throw new Error('Invalid disposable fixture state')
  }
}

export function fixtureAllowed(host, env, platform, arch) {
  const required = {
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'Guan21/devcrew-private',
    GITHUB_RUN_ID: host.runId,
    RUNNER_OS: 'Windows',
    RUNNER_ENVIRONMENT: 'github-hosted',
    ORCA_DISPOSABLE_NATIVE_UI: '1',
    ORCA_BACKGROUND_LAUNCH: '1'
  }
  return (
    platform === 'win32' &&
    arch === 'x64' &&
    host.repository === required.GITHUB_REPOSITORY &&
    host.runner === required.RUNNER_ENVIRONMENT &&
    host.platform === required.RUNNER_OS &&
    host.background === '1' &&
    /^\d+$/.test(host.runId) &&
    Object.entries(required).every(([k, v]) => env[k] === undefined || env[k] === v) &&
    Boolean(
      env.ORCA_AGENT_LAUNCH_TOKEN &&
      env.ORCA_PANE_KEY &&
      !env.ORCA_CLI_CWD &&
      /^term_[\w-]+$/.test(env.ORCA_TERMINAL_HANDLE)
    )
  )
}

// Mirror the local events used by orchestration-legacy-worker-restart-recovery.spec.ts.
export async function notifyActivity(env, event, post) {
  const port = env.ORCA_AGENT_HOOK_PORT
  requireValid(/^\d{1,5}$/.test(port) && Number(port) > 0 && Number(port) < 65536)
  requireValid(
    env.ORCA_AGENT_HOOK_TOKEN &&
      env.ORCA_AGENT_LAUNCH_TOKEN &&
      env.ORCA_PANE_KEY &&
      env.ORCA_WORKTREE_ID
  )
  requireValid(['SessionStart', 'UserPromptSubmit'].includes(event))
  const response = await post(`http://127.0.0.1:${port}/hook/codex`, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(4500),
    headers: {
      'Content-Type': 'application/json',
      'X-Orca-Agent-Hook-Token': env.ORCA_AGENT_HOOK_TOKEN
    },
    body: JSON.stringify({
      paneKey: env.ORCA_PANE_KEY,
      tabId: env.ORCA_TAB_ID,
      worktreeId: env.ORCA_WORKTREE_ID,
      env: env.ORCA_AGENT_HOOK_ENV,
      version: env.ORCA_AGENT_HOOK_VERSION,
      launchToken: env.ORCA_AGENT_LAUNCH_TOKEN,
      payload: { hook_event_name: event, prompt: 'Offline Harness protocol fixture' }
    })
  })
  requireValid(response.ok)
}

export function promptReader(endPaste, onPrompt) {
  const start = '\x1b[200~'
  const end = '\x1b[201~'
  let pending = ''
  let notified = false
  let done = false
  return (chunk) => {
    if (done) {
      return
    }
    pending += chunk
    requireValid(pending.length <= 131072)
    const begin = pending.indexOf(start)
    if (begin === -1) {
      return
    }
    const stop = pending.indexOf(end, begin + start.length)
    if (stop === -1) {
      return
    }
    if (!notified) {
      notified = true
      endPaste()
    }
    if (!pending.slice(stop + end.length).includes('\r')) {
      return
    }
    done = true
    const prompt = pending.slice(begin + start.length, stop)
    pending = ''
    onPrompt(prompt)
  }
}

export function parseDispatch(prompt, from, content) {
  const [header, spec, extra] = prompt.replace(/\r\n?/g, '\n').split('=== TASK ===\n')
  requireValid(header.includes('You are a dispatched worker.') && spec && extra === undefined)
  const { tasks } = JSON.parse(content)
  const role = ['MAKE', 'VERIFY'].find(
    (name, i) => tasks[i]?.spec === spec.trimEnd() && spec.includes(`HARNESS_CI_${name}`)
  )
  requireValid(role && tasks.length === 2)
  const assignment = header.match(/Your task ID is: (task_[\w-]+)/)?.[1]
  const fields = header.match(
    /orchestration send --from (term_[\w-]+) --dispatch-capability (dcap_[\w-]+) --type worker_done .*? --task-id (task_[\w-]+) --dispatch-id (ctx_[\w-]+) --outcome succeeded/
  )
  requireValid(fields && fields[1] === from && assignment === fields[3])
  return { role, from, capability: fields[2], task: fields[3], dispatch: fields[4] }
}

export async function sendCompletion(data, stage, release, invoke) {
  if (data.role === 'MAKE') {
    stage('WAIT_RELEASE')
    await release()
  }
  stage(`SEND_${data.role}`)
  await invoke([
    'orchestration',
    'send',
    '--from',
    data.from,
    '--dispatch-capability',
    data.capability,
    '--type',
    'worker_done',
    '--subject',
    data.role === 'MAKE' ? 'HARNESS_CI_MAKE' : 'DEVCREW_PASS',
    '--body',
    'Offline fixture received its assigned task. Protocol checks passed. No model ran or files changed.',
    '--task-id',
    data.task,
    '--dispatch-id',
    data.dispatch,
    '--outcome',
    'succeeded',
    '--json'
  ])
  stage(`${data.role}_DONE`)
}

function verifySummary(report, result, source) {
  requireValid(report?.version === 1 && report.source === source && report.phase === 'completed')
  requireValid(
    report.completed === 2 && report.totalStarts === 2 && report.totalEstimatedUsdCents === 60
  )
  requireValid(
    report.acceptance === 'not_evaluated' &&
      report.testOutcome === 'not_evaluated' &&
      report.actualCost === 'unavailable'
  )
  for (const k of ['run', 'worktree', 'digest', 'executionDigest']) {
    requireValid(report[k] === result[k])
  }
  requireValid(
    report.tasks.length === 2 &&
      report.tasks.every((row, i) =>
        ['id', 'taskId', 'dispatchId', 'state'].every((k) => row[k] === result.tasks[i][k])
      )
  )
  requireValid(
    !/HARNESS_CI_|Offline fixture received|Protocol checks passed|dcap_|"(?:resumeDigest|workerSummary|reportedFiles|body|spec|prompt|command|agentTerminalHandle|capability)":/.test(
      JSON.stringify(report)
    )
  )
}

export async function verifyReports(result, args, publish, invoke) {
  const checked = await invoke(['harness', 'report', ...args])
  verifySummary(checked, result, 'rechecked_checkpoint')
  const receipts = checked.receipts
  requireValid(receipts.length === 2 && new Set(receipts.map((r) => r.messageId)).size === 2)
  requireValid(
    receipts.every(
      (r, i) =>
        r.dispatchId === result.tasks[i].dispatchId &&
        /^msg_[\w-]+$/.test(r.messageId) &&
        r.modifiedFileCount === 0 &&
        /^[a-f0-9]{64}$/.test(r.summarySha256)
    )
  )
  publish('checked.json', checked)
  const imported = await invoke([
    'harness',
    'report',
    '--file',
    'blocks.json',
    '--receipt',
    'checked.json',
    '--json'
  ])
  verifySummary(imported, result, 'imported_receipt')
  requireValid(!('receipts' in imported))
}

export async function runCoordinator(target, stage, publish, invoke) {
  let run = target.run
  if (!run) {
    stage('CREATE')
    const result = await invoke([
      'orchestration',
      'run-create',
      '--objective',
      'Windows offline Harness acceptance',
      '--json'
    ])
    run = result.run?.id ?? result.runId
  }
  requireValid(/^run_[\w-]+$/.test(run))
  const args = [
    '--file',
    'blocks.json',
    '--run',
    run,
    '--worktree',
    target.worktree,
    '--checkpoint',
    `devcrew-${run}`,
    '--max-parallel',
    '1',
    '--json'
  ]
  stage('PLAN')
  const plan = await invoke(['harness', 'plan', ...args])
  const { executionDigest } = plan
  requireValid(
    plan.digest === target.digest &&
      plan.worktree === target.worktree &&
      plan.run === run &&
      /^[a-f0-9]{64}$/.test(executionDigest)
  )
  publish('run.json', { run, executionDigest })
  stage('CONNECT')
  const result = await invoke(['harness', 'connect', ...args, '--digest', target.digest])
  const { status, acceptance, tasks, budget } = result
  requireValid(
    result.run === run &&
      result.executionDigest === executionDigest &&
      result.digest === target.digest &&
      result.worktree === target.worktree
  )
  requireValid(
    status === 'workers_succeeded' &&
      acceptance === 'not_evaluated' &&
      tasks.length === 2 &&
      tasks.every((t) => t.state === 'succeeded')
  )
  requireValid(
    budget.totalStarts === 2 &&
      Number.isSafeInteger(budget.totalEstimatedUsdCents) &&
      budget.totalEstimatedUsdCents >= 0
  )
  stage('REPORT')
  let stageChecked = false
  try {
    await verifyReports(
      result,
      args,
      (name, value) => {
        publish(name, value)
        stageChecked = true
      },
      invoke
    )
    publish('reports.json', { checkpoint: true, offline: true })
  } catch {
    publish('reports.json', { checkpoint: stageChecked, offline: false })
  }
  publish('end.json', {
    status,
    totalStarts: budget.totalStarts,
    totalEstimatedUsdCents: budget.totalEstimatedUsdCents,
    acceptance,
    taskCount: tasks.length
  })
  stage('COMPLETE')
}

const ready = '\x1b]0;Codex Ready\x07'
async function main() {
  const [, , directory, ...args] = process.argv
  if (args.includes('app-server')) {
    process.stderr.write("error: unrecognized subcommand 'app-server'\n")
    process.exitCode = 2
    return
  }
  if (args.includes('--version') || args.includes('--help') || args.includes('-V')) {
    process.stdout.write('codex-cli 0.132.0\n')
    return
  }
  const root = realpathSync.native(directory)
  const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8').replace(/^\uFEFF/, ''))
  requireValid(fixtureAllowed(read('hosted.json'), process.env, process.platform, process.arch))
  let coordinator = false
  try {
    writeFileSync(join(root, 'coordinator.claim'), '1', { flag: 'wx' })
    coordinator = true
  } catch (error) {
    if (error.code !== 'EEXIST') {
      throw error
    }
  }
  let current = 'CLAIMED'
  const stage = (value) => {
    current = value
    writeFileSync(join(root, coordinator ? 'coordinator.txt' : 'worker.txt'), value)
  }
  const publish = (name, value) => {
    const destination = join(root, name)
    requireValid(!existsSync(destination))
    writeFileSync(`${destination}.tmp`, JSON.stringify(value), { flag: 'wx' })
    renameSync(`${destination}.tmp`, destination)
  }
  const fail = () => {
    stage(`FAIL_${current}`)
    process.exitCode = 1
  }
  try {
    stage('CLAIMED')
    const announce = () =>
      process.stdout.write(`${ready}OpenAI Codex\nmodel: e2e\ndirectory: e2e\n`)
    process.stdin.setRawMode?.(true)
    process.stdin.setEncoding('utf8')
    if (coordinator) {
      process.stdin.resume()
      announce()
    }
    const deadline = Date.now() + 60000
    while (!existsSync(join(root, 'target.json'))) {
      requireValid(Date.now() < deadline)
      await delay(100)
    }
    const target = read('target.json')
    requireValid(isAbsolute(target.cli) && basename(target.cli).toLowerCase() === 'orca.exe')
    requireValid(
      /^identity:wt2:local:[\w-]+$/.test(target.worktree) && /^[a-f0-9]{64}$/.test(target.digest)
    )
    const { runProcess } = await import('./run-process.mjs')
    const invoke = async (argv) => {
      const result = await runProcess(target.cli, argv, {
        cwd: root,
        env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
        timeoutMs: argv[1] === 'connect' ? 480000 : 60000
      })
      if (result.exitCode !== 0) {
        for (const output of [result.stderr, result.stdout]) {
          try {
            const failure = JSON.parse(output.trim()).error
            if (argv[1] === 'connect') {
              publish('failure.json', runtimeFault(failure.data))
            }
            if (
              typeof failure.data?.gap === 'string' &&
              /^(identity|terminal|outcome|missing_status|stale_status|liveness|attention)$/.test(
                failure.data.gap
              )
            ) {
              writeFileSync(join(root, 'worker-gap.txt'), failure.data.gap, { flag: 'wx' })
            }
            const reason = failure.data?.reason ?? failure.code
            if (
              typeof reason === 'string' &&
              /^(?:runtime_unverified|run_changed|worker_unverifiable|worker_identity|worker_not_running|worker_not_ready|launch_unconfirmed|human_input|invalid_argument|consumer_fenced|timeout|task_blocked_or_failed|completion_unverified|worker_not_found|review_\w{1,18}|checkpoint_changed|harness_control_unavailable|harness_staging_incomplete)$/.test(
                reason
              )
            ) {
              writeFileSync(join(root, 'error-kind.txt'), reason, { flag: 'wx' })
            }
          } catch {
            /* Do not retain command output. */
          }
        }
        requireValid(false)
      }
      const body = JSON.parse(result.stdout.trim().replace(/^\uFEFF/, ''))
      requireValid(body.ok && body.result)
      return body.result
    }
    if (coordinator) {
      await runCoordinator(target, stage, publish, invoke)
      return
    }
    stage('SESSION')
    await notifyActivity(process.env, 'SessionStart', fetch)
    stage('READY')
    const release = async () => {
      const until = Date.now() + 180000
      while (!existsSync(join(root, 'release'))) {
        requireValid(Date.now() < until)
        await delay(100)
      }
    }
    const reader = promptReader(
      () => process.stdout.write('\x1b[?25h'),
      (prompt) => {
        const data = parseDispatch(prompt, process.env.ORCA_TERMINAL_HANDLE, target.content)
        stage('ACK')
        process.stdout.write('\x1b]0;Codex Working\x07ACK\n')
        setTimeout(() => process.stdout.write(ready), 100)
        void notifyActivity(process.env, 'UserPromptSubmit', fetch)
          .then(() => sendCompletion(data, stage, release, invoke))
          .catch(fail)
      }
    )
    process.stdin.on('data', (chunk) => {
      try {
        reader(chunk)
      } catch {
        fail()
      }
    })
    process.stdin.resume()
    announce()
  } catch {
    fail()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.exitCode = 1
  })
}
