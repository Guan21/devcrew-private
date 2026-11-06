import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  executeJournaledTask,
  interruptedTasks,
  acquireSessionLock,
  taskJournal
} from './devcrew-local-codex-journal.mjs'
import { latestControl, pollWorker, updateHeartbeat } from './devcrew-local-codex-watch.mjs'
import { parseTrustedTask, selectPendingTasks } from './devcrew-local-codex-worker.mjs'
import { loadProcessTransport, readReport, writeReport } from './devcrew-local-codex-runtime.mjs'
import {
  startupDefinition,
  verifyStartupReadback,
  installStartup,
  registerStartup
} from './devcrew-local-codex-startup.mjs'
import { parseBootstrapOptions } from './devcrew-local-codex-bootstrap.mjs'

const roots = []
const workerSha = 'b'.repeat(40)
const task = {
  id: 'autonomy-task-one',
  branch: 'review/autonomy-source',
  sha: 'a'.repeat(40),
  mode: 'qa',
  goal: 'Inspect immutable HEAD and source inventory with actual commands.'
}
const options = { mode: '--watch', publish: true, drafts: true, workerSha }
function temporary() {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-autonomy-'))
  roots.push(root)
  return root
}
afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
function owner(body, id = 1) {
  return { id, body, user: { login: 'Guan21' }, author_association: 'OWNER' }
}
function queued(value = task, id = 1) {
  return owner(`DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(value)}`, id)
}
function control(action, id, sha = workerSha) {
  return owner(`DEVCREW_LOCAL_CODEX_CONTROL_V1\n${JSON.stringify({ action, workerSha: sha })}`, id)
}
function report(value = task) {
  return {
    version: 2,
    task: JSON.stringify(value),
    id: value.id,
    sha: value.sha,
    workerSha,
    passed: true,
    published: false,
    codex: { commands: 1 },
    steps: []
  }
}
function fixture() {
  const home = temporary()
  const comments = [queued()]
  const calls = []
  const state = { runs: 0, loseResult: false, loseHealth: false }
  const command = async (bin, args, cwd, input) => {
    calls.push({ bin, args, input })
    if (bin === 'git') {
      return args[0] === 'rev-parse' ? workerSha : ''
    }
    const method = args[args.indexOf('--method') + 1]
    if (!args.includes('--method')) {
      return JSON.stringify([comments])
    }
    const body = JSON.parse(input).body
    if (method === 'PATCH') {
      const id = Number(args[3].split('/').at(-1))
      const comment = comments.find((item) => item.id === id)
      if (!comment) {
        throw new Error('Missing remote comment')
      }
      comment.body = body
      return JSON.stringify(comment)
    }
    const comment = owner(body, comments.reduce((max, item) => Math.max(max, item.id), 0) + 1)
    comments.push(comment)
    if (state.loseHealth && body.startsWith('DEVCREW_LOCAL_CODEX_HEALTH_V1')) {
      state.loseHealth = false
      throw new Error('Lost health acknowledgement')
    }
    if (state.loseResult && body.startsWith('DEVCREW_LOCAL_CODEX_RESULT_V1')) {
      state.loseResult = false
      throw new Error('Lost receipt acknowledgement')
    }
    return JSON.stringify(comment)
  }
  const params = {
    root: home,
    home,
    options,
    command,
    parseTask: parseTrustedTask,
    selectTasks: selectPendingTasks,
    runTask: async (root, value, opts) => {
      state.runs++
      expect(opts.publish).toBe(false)
      return report(value)
    }
  }
  return { home, comments, calls, state, params }
}

describe('persistent at-most-once execution and outbox', () => {
  it('keeps local readiness idle and delivered without turning it into a full validation pass', async () => {
    const f = fixture()
    const local = {
      ...task,
      workerSha,
      typecheck: 'deferred',
      publish: false,
      files: ['src/shared/example.ts']
    }
    f.comments[0] = queued(local)
    f.params.options = { ...f.params.options, localOnly: true, drafts: false }
    f.params.runTask = async () => ({
      ...report(local),
      steps: [{ name: 'lint-0', passed: true }],
      passed: false,
      outcome: 'LOCAL_READY',
      validation: 'pending',
      localChecksPassed: true,
      codex: { headSha: local.sha, successfulCommands: 1 },
      localValidation: {
        root: f.home,
        tree: 'c'.repeat(40),
        fingerprint: 'd'.repeat(64),
        paths: local.files
      }
    })
    const result = await pollWorker(f.params)
    expect(result.report.outcome).toBe('LOCAL_READY')
    const session = readReport(join(f.home, 'session.json'))
    expect(session.state).toBe('idle')
    expect(session.reason).toBe('local-validation-ready')
    expect(session.lastTask.result).toBe('LOCAL_READY')
  })
  it('accepts optional immutable Worker binding and refuses wrong-revision execution', async () => {
    const bound = { ...task, workerSha }
    expect(parseTrustedTask(queued(bound))).toEqual(bound)
    expect(() => parseTrustedTask(queued({ ...task, workerSha: 'HEAD' }))).toThrow()
    const f = fixture()
    f.comments[0] = queued({ ...task, workerSha: 'c'.repeat(40) })
    expect((await pollWorker(f.params)).blocked).toBe(true)
    expect(f.state.runs).toBe(0)
    expect(readReport(join(f.home, 'session.json')).state).toBe('worker-mismatch')
  })
  it('persists a claim before side effects and never reruns a completed task from a different root', async () => {
    const home = temporary()
    let calls = 0
    const execute = async () => {
      expect(readReport(taskJournal(home, task.id).claim).task).toBe(JSON.stringify(task))
      calls++
      return report()
    }
    await executeJournaledTask(home, task, workerSha, execute)
    await executeJournaledTask(home, task, 'c'.repeat(40), execute)
    expect(calls).toBe(1)
    expect(interruptedTasks(home)).toEqual([])
  })
  it('preserves an interrupted claim and blocks replay or changed input', async () => {
    const home = temporary()
    await expect(
      executeJournaledTask(home, task, workerSha, () => {
        throw new Error('crash')
      })
    ).rejects.toThrow('crash')
    expect(interruptedTasks(home)).toEqual([task.id])
    await expect(executeJournaledTask(home, task, workerSha, () => report())).rejects.toThrow(
      'never replayed'
    )
    await expect(
      executeJournaledTask(home, { ...task, sha: 'c'.repeat(40) }, workerSha, () => report())
    ).rejects.toThrow('reused')
  })
  it('does not follow linked journal paths', () => {
    const home = temporary()
    symlinkSync(
      temporary(),
      join(home, 'claims'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    expect(() => taskJournal(home, task.id)).toThrow('Unsafe')
  })
  it('delivers a lost acknowledgement exactly once without replaying Codex', async () => {
    const f = fixture()
    f.state.loseResult = true
    await expect(pollWorker(f.params)).rejects.toThrow('Lost')
    await pollWorker(f.params)
    expect(f.state.runs).toBe(1)
    expect(
      f.comments.filter((item) => item.body.startsWith('DEVCREW_LOCAL_CODEX_RESULT_V1'))
    ).toHaveLength(1)
    expect(readReport(taskJournal(f.home, task.id).report).published).toBe(true)
  })
  it('does not replay historical remote receipts when the local root changes', async () => {
    const f = fixture()
    f.comments.push(owner(`DEVCREW_LOCAL_CODEX_RESULT_V1\nTask: ${task.id}\nResult: PASS`, 2))
    await pollWorker(f.params)
    expect(f.state.runs).toBe(0)
  })
  it('delivers the outbox even if its queued task was retired', async () => {
    const f = fixture()
    f.state.loseResult = true
    await expect(pollWorker(f.params)).rejects.toThrow()
    f.comments[0].body = 'Retired original task payload'
    await pollWorker(f.params)
    expect(f.state.runs).toBe(1)
    expect(readReport(taskJournal(f.home, task.id).report).published).toBe(true)
  })
  it('blocks all new work after a crash, preserving the old task instead of skipping it', async () => {
    const f = fixture()
    await expect(
      executeJournaledTask(f.home, task, workerSha, () => {
        throw new Error('crash')
      })
    ).rejects.toThrow()
    f.comments[0] = queued({ ...task, id: 'unrelated-second-task' })
    expect((await pollWorker(f.params)).blocked).toBe(true)
    expect(f.state.runs).toBe(0)
  })
  it('refuses conflicting queued IDs and never executes either version', async () => {
    const f = fixture()
    f.comments.push(queued({ ...task, sha: 'd'.repeat(40) }, 2))
    await expect(pollWorker(f.params)).rejects.toThrow('Conflicting')
    expect(f.state.runs).toBe(0)
  })
  it('processes one task per fresh queue poll and skips its finished shared report', async () => {
    const f = fixture()
    f.params.options = { ...options, publish: false }
    f.comments.push(queued({ ...task, id: 'autonomy-task-two' }, 2))
    await pollWorker(f.params)
    await pollWorker(f.params)
    await pollWorker(f.params)
    expect(f.state.runs).toBe(2)
  })
})

describe('remote drain controls and sanitized health', () => {
  it('binds controls to owner, immutable Worker SHA, exact schema and increasing comment ID', () => {
    expect(latestControl([control('pause', 3), control('resume', 4)], workerSha)).toEqual({
      id: 4,
      action: 'resume'
    })
    for (const item of [
      control('stop', 3, 'c'.repeat(40)),
      { ...control('stop', 4), user: { login: 'other' } },
      owner('DEVCREW_LOCAL_CODEX_CONTROL_V1\n{"action":"stop"}', 5)
    ]) {
      expect(latestControl([item], workerSha)).toBeNull()
    }
    expect(latestControl([control('stop', 3)], workerSha, 3)).toBeNull()
  })
  it('pauses before next work, persists pause across restart, resumes on a newer control, and stops', async () => {
    const f = fixture()
    f.comments.push(control('pause', 2))
    expect((await pollWorker(f.params)).paused).toBe(true)
    f.comments.splice(1, 1)
    expect((await pollWorker(f.params)).paused).toBe(true)
    f.comments.push(control('resume', 5))
    await pollWorker(f.params)
    expect(f.state.runs).toBe(1)
    f.comments.push(control('stop', 10))
    expect((await pollWorker(f.params)).stop).toBe(true)
  })
  it('updates one health comment across transitions and suppresses unchanged heartbeats for 15 minutes', async () => {
    const f = fixture()
    const value = { workerSha, state: 'idle' }
    await updateHeartbeat(f.home, value, f.comments, f.params.command, 1000)
    await updateHeartbeat(f.home, value, f.comments, f.params.command, 2000)
    await updateHeartbeat(f.home, { ...value, state: 'paused' }, f.comments, f.params.command, 3000)
    await updateHeartbeat(
      f.home,
      { ...value, state: 'paused' },
      f.comments,
      f.params.command,
      1_000_000
    )
    expect(
      f.comments.filter((item) => item.body.startsWith('DEVCREW_LOCAL_CODEX_HEALTH_V1'))
    ).toHaveLength(1)
    expect(f.calls.filter((item) => item.args.includes('--method'))).toHaveLength(3)
    expect(f.comments.at(-1).body).not.toContain(f.home)
  })
  it('refreshes health during a long task and clears the interval afterward', async () => {
    vi.useFakeTimers()
    const f = fixture()
    let complete
    f.params.runTask = async () => {
      f.state.runs++
      await new Promise((done) => {
        complete = done
      })
      return report()
    }
    const running = pollWorker(f.params)
    await vi.advanceTimersByTimeAsync(0)
    expect(f.state.runs).toBe(1)
    const started = readReport(join(f.home, 'heartbeat.json')).at
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(readReport(join(f.home, 'heartbeat.json')).at).toBeGreaterThan(started)
    expect(readReport(join(f.home, 'session.json')).state).toBe('running')
    complete()
    await running
    expect(readReport(join(f.home, 'session.json')).state).toBe('idle')
    expect(vi.getTimerCount()).toBe(0)
    expect(
      f.comments.filter((item) => item.body.startsWith('DEVCREW_LOCAL_CODEX_HEALTH_V1'))
    ).toHaveLength(1)
  })
  it('reconciles a lost health-create response without multiplying comments or starting work early', async () => {
    const f = fixture()
    f.state.loseHealth = true
    await expect(pollWorker(f.params)).rejects.toThrow('Lost health')
    expect(f.state.runs).toBe(0)
    await pollWorker(f.params)
    expect(
      f.comments.filter((item) => item.body.startsWith('DEVCREW_LOCAL_CODEX_HEALTH_V1'))
    ).toHaveLength(1)
    expect(f.state.runs).toBe(1)
  })
  it('never invokes a task when the queue cannot be read', async () => {
    const f = fixture()
    f.params.command = async () => {
      throw new Error('offline')
    }
    await expect(pollWorker(f.params)).rejects.toThrow('offline')
    expect(f.state.runs).toBe(0)
  })
})

describe('shared session recovery', () => {
  it('refuses live owners and only its matching token can release a lock', () => {
    const home = temporary()
    const release = acquireSessionLock(home)
    expect(() => acquireSessionLock(home)).toThrow('live or unverifiable')
    release()
    expect(existsSync(join(home, 'worker.lock'))).toBe(false)
  })
  it('archives a proven exited same-host session without treating its claim as complete', async () => {
    const home = temporary()
    const old = acquireSessionLock(home)
    await expect(
      executeJournaledTask(home, task, workerSha, () => {
        throw new Error('crash')
      })
    ).rejects.toThrow()
    const ownerFile = join(home, 'worker.lock/pid.json')
    const snapshot = readReport(ownerFile)
    writeReport(ownerFile, { ...snapshot, pid: 123456 })
    const release = acquireSessionLock(home, () => {
      const error = new Error('exited')
      error.code = 'ESRCH'
      throw error
    })
    old()
    expect(existsSync(ownerFile)).toBe(true)
    expect(existsSync(join(home, `exited-lock-${snapshot.token}`))).toBe(true)
    expect(interruptedTasks(home)).toEqual([task.id])
    release()
  })
  it.each(['remote', 'legacy', 'permission'])('preserves an unverifiable %s session', (kind) => {
    const home = temporary()
    mkdirSync(join(home, 'worker.lock'))
    writeReport(
      join(home, 'worker.lock/pid.json'),
      kind === 'legacy'
        ? { pid: 123 }
        : {
            pid: 123,
            token: 'old-owner',
            host: kind === 'remote' ? `${hostname()}-remote` : hostname()
          }
    )
    expect(() =>
      acquireSessionLock(home, () => {
        const error = new Error('unverifiable')
        error.code = 'EPERM'
        throw error
      })
    ).toThrow()
    expect(existsSync(join(home, 'worker.lock/pid.json'))).toBe(true)
  })
})

const startup = {
  root: 'E:\\github\\DevCrew & private',
  node: 'C:\\Program Files\\nodejs\\node.exe',
  sha: workerSha,
  sid: 'S-1-5-21-123-456-789-1001',
  user: 'HOST\\owner'
}
describe('ordinary-user pinned Windows startup', () => {
  it('accepts native readback with omitted schema defaults and the resolved trigger account', () => {
    const definition = startupDefinition(startup)
    const canonical = definition.document
      .replaceAll('&quot;', '"')
      .replace('<RunLevel>LeastPrivilege</RunLevel>', '')
      .replaceAll('<Enabled>true</Enabled>', '')
      .replace('<AllowStartOnDemand>true</AllowStartOnDemand>', '')
      .replace(`<UserId>${startup.sid}</UserId>`, `<UserId>${startup.user.toUpperCase()}</UserId>`)
    expect(() => verifyStartupReadback(canonical, definition)).not.toThrow()
  })
  it.skipIf(process.platform !== 'win32')(
    'waits for the hidden native bootstrap and returns its failure to the scheduler',
    async () => {
      const root = temporary()
      const probe = join(root, 'bootstrap & probe.mjs')
      const output = join(root, 'observed.json')
      writeFileSync(
        probe,
        `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.argv.slice(2))); setTimeout(() => process.exit(17), 250)`
      )
      const { runProcess } = await loadProcessTransport(process.cwd())
      const result = await runProcess({
        program: join(process.env.SystemRoot, 'System32', 'wscript.exe'),
        args: [
          '//B',
          '//NoLogo',
          '//E:VBScript',
          resolve('config/scripts/devcrew-local-codex-startup.vbs'),
          process.execPath,
          probe,
          workerSha
        ],
        cwd: root,
        timeoutMs: 10_000
      })
      expect(result.code).toBe(17)
      expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual([
        '--foreground',
        '--expected-sha',
        workerSha
      ])
    }
  )
  it('requires an exact SHA for the supervised bootstrap and keeps legacy detached startup', () => {
    expect(parseBootstrapOptions([])).toEqual({ foreground: false, expectedSha: null })
    expect(parseBootstrapOptions(['--foreground', '--expected-sha', workerSha])).toEqual({
      foreground: true,
      expectedSha: workerSha
    })
    for (const args of [
      ['--foreground'],
      ['--foreground', '--expected-sha', 'HEAD'],
      ['--foreground', '--expected-sha', workerSha, '--extra']
    ]) {
      expect(() => parseBootstrapOptions(args)).toThrow()
    }
  })
  it('uses a hidden supervised logon with LeastPrivilege, immutable SHA and no stored password', () => {
    const definition = startupDefinition(startup)
    expect(definition.document).toContain('wscript.exe</Command>')
    expect(definition.args).toContain('//B //NoLogo')
    expect(definition.args).toContain('devcrew-local-codex-startup.vbs')
    const launcher = readFileSync(
      new URL('./devcrew-local-codex-startup.vbs', import.meta.url),
      'utf8'
    )
    expect(launcher).toContain('shell.Run(command, 0, True)')
    expect(launcher).toContain('WScript.Quit status')
    expect(definition.document).toContain('<RunLevel>LeastPrivilege</RunLevel>')
    expect(definition.document).toContain('<LogonType>InteractiveToken</LogonType>')
    expect(launcher).toContain('--foreground --expected-sha')
    expect(definition.args).toContain(workerSha)
    expect(definition.document).not.toMatch(/HighestAvailable|<Password>|powershell|cmd.exe/)
    expect(() => verifyStartupReadback(definition.document, definition)).not.toThrow()
    expect(() =>
      verifyStartupReadback(
        definition.document.replace('LeastPrivilege', 'HighestAvailable'),
        definition
      )
    ).toThrow()
  })
  it.each([
    ['MultipleInstancesPolicy', 'Parallel'],
    ['ExecutionTimeLimit', 'PT1H'],
    ['Count', '0'],
    ['Interval', 'PT10M'],
    ['AllowHardTerminate', 'true'],
    ['StopIfGoingOnBatteries', 'true'],
    ['DisallowStartIfOnBatteries', 'true'],
    ['StartWhenAvailable', 'false'],
    ['AllowStartOnDemand', 'false'],
    ['Delay', 'PT1H'],
    ['Enabled', 'false']
  ])('rejects altered scheduler policy %s', (tag, value) => {
    const definition = startupDefinition(startup)
    const changed = definition.document.replace(
      new RegExp(`<${tag}>[^<]*</${tag}>`),
      `<${tag}>${value}</${tag}>`
    )
    expect(() => verifyStartupReadback(changed, definition)).toThrow()
  })
  it.each([
    { root: 'relative' },
    { root: 'E:\\bad"path' },
    { root: 'E:\\bad%PATH%path' },
    { node: 'node.exe' },
    { sha: 'HEAD' },
    { sid: 'other-user' }
  ])('rejects unsafe startup input %j', (change) => {
    expect(() => startupDefinition({ ...startup, ...change })).toThrow()
  })
  it('registers without overwrite, verifies readback and preserves the installation XML', async () => {
    const home = temporary()
    const definition = startupDefinition(startup)
    const calls = []
    const command = async (bin, args) => {
      calls.push({ bin, args })
      return definition.document
    }
    await registerStartup(home, definition, command)
    expect(calls[0].args).toEqual([
      '/Create',
      '/TN',
      definition.name,
      '/XML',
      join(home, 'startup.xml')
    ])
    expect(readFileSync(join(home, 'startup.xml'), 'utf16le')).toBe(`\ufeff${definition.document}`)
    await expect(
      registerStartup(home, startupDefinition({ ...startup, sha: 'c'.repeat(40) }), command)
    ).rejects.toThrow('differs')
    expect(calls).toHaveLength(2)
  })
  it('never mutates scheduling on a non-Windows host', async () => {
    let calls = 0
    await expect(
      installStartup(
        temporary(),
        async () => {
          calls++
          return ''
        },
        'linux'
      )
    ).rejects.toThrow('native Windows')
    expect(calls).toBe(0)
  })
})

it('blocks new work and reports blocked health when the dedicated Worker HEAD changes', async () => {
  const f = fixture()
  const original = f.params.command
  f.params.command = (bin, args, ...rest) =>
    bin === 'git' ? Promise.resolve('d'.repeat(40)) : original(bin, args, ...rest)
  await expect(pollWorker(f.params)).rejects.toThrow('Worker code')
  expect(f.state.runs).toBe(0)
  expect(readReport(join(f.home, 'session.json')).state).toBe('blocked')
})
