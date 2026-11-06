import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
import { verifyLocalArtifact } from './devcrew-local-codex-local-artifact.mjs'
import {
  extractTestDiagnostics,
  testDiagnosticReceiptLines
} from './devcrew-local-codex-test-diagnostics.mjs'
import { auditReceiptLines } from './devcrew-local-codex-audit.mjs'
import {
  classifyCodexFailure,
  failureReceiptLines,
  retryableBeforeTools
} from './devcrew-local-codex-failure.mjs'

export function resolveProgram(name, env = process.env, platform = process.platform) {
  const extensions = platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const searchPath = env.PATH ?? env.Path ?? ''
  for (const directory of searchPath.split(delimiter)) {
    if (!isAbsolute(directory)) {
      continue
    }
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`)
      if (existsSync(candidate) && statSync(candidate).isFile()) {
        return candidate
      }
    }
  }
  throw new Error(`Required executable unavailable: ${name}`)
}

export async function loadProcessTransport(root) {
  const { build } = await import('esbuild')
  const bundled = await build({
    entryPoints: [join(root, 'src/shared/child-process/run-process.ts')],
    bundle: true,
    write: false,
    platform: 'node',
    format: 'esm',
    logLevel: 'silent'
  })
  return import(
    `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString('base64')}`
  )
}

export async function prepareHookEnvironment(root, runProcess, env = process.env) {
  if (process.platform !== 'win32') {
    return { ...env }
  }
  let home = root
  for (const name of ['.context', 'devcrew-local-codex']) {
    home = join(home, name)
    const state = lstatSync(home, { throwIfNoEntry: false })
    if (state && (!state.isDirectory() || state.isSymbolicLink())) {
      throw new Error('Hook toolchain requires owned regular metadata directories')
    }
    if (!state) {
      mkdirSync(home, { mode: 0o700 })
    }
  }
  const bin = mkdtempSync(join(home, 'corepack-'))
  const result = await runProcess({
    program: resolveProgram('corepack', env),
    args: ['enable', '--install-directory', bin, 'pnpm'],
    cwd: root,
    env: { ...env, ORCA_BACKGROUND_LAUNCH: '1' },
    timeoutMs: 120_000,
    maxOutputBytes: 1024 * 1024,
    terminationBarrier: true
  })
  if (result.timedOut || result.outputTruncated || result.code !== 0) {
    const error = new Error('Corepack hook toolchain preparation failed')
    error.localOutput = `${result.stdout}\n${result.stderr}`.slice(-4000)
    throw error
  }
  for (const name of ['pnpm', 'pnpm.cmd']) {
    const state = lstatSync(join(bin, name), { throwIfNoEntry: false })
    if (!state?.isFile() || state.isSymbolicLink()) {
      throw new Error('Corepack did not produce regular pnpm shims')
    }
  }
  return {
    ...Object.fromEntries(Object.entries(env).filter(([key]) => key.toLowerCase() !== 'path')),
    PATH: `${bin}${delimiter}${env.PATH ?? env.Path ?? ''}`
  }
}

export async function createCommandRunner(root, baseEnv = process.env) {
  const { runProcess } = await loadProcessTransport(root)
  const commandEnv = await prepareHookEnvironment(root, runProcess, baseEnv)
  return async (name, args, cwd = root, input, timeoutMs = 120_000, env = {}) => {
    const started = performance.now()
    let result
    try {
      result = await runProcess({
        program: name === 'node' ? process.execPath : resolveProgram(name, commandEnv),
        args:
          name === 'git' && process.platform === 'win32'
            ? ['-c', 'core.longpaths=true', ...args]
            : args,
        cwd,
        input,
        env: { ...commandEnv, ...env, ORCA_BACKGROUND_LAUNCH: '1' },
        timeoutMs,
        maxOutputBytes: 5 * 1024 * 1024,
        terminationBarrier: true
      })
    } catch (error) {
      error.localProcess = {
        exitCode: null,
        signal: null,
        timedOut: null,
        outputTruncated: null,
        elapsedMs: Math.round(performance.now() - started),
        spawnErrorCode: error.code ?? null
      }
      if (name === 'codex' && args.includes('exec')) {
        error.localProcess.failureKind = classifyCodexFailure('', error.localProcess)
      }
      throw error
    }
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      const error = new Error(`Command failed: ${name}`)
      error.localOutput = `${result.stdout}\n${result.stderr}`.slice(-4000)
      if (args.includes('node_modules/vitest/vitest.mjs')) {
        error.testDiagnostics = extractTestDiagnostics(result.stdout, args)
      }
      error.localProcess = {
        exitCode: result.code,
        signal: result.signal,
        timedOut: result.timedOut,
        outputTruncated: result.outputTruncated ?? false,
        elapsedMs: Math.round(performance.now() - started),
        spawnErrorCode: null
      }
      if (name === 'codex' && args.includes('exec')) {
        error.localProcess.failureKind = classifyCodexFailure(result.stdout, error.localProcess)
        error.localProcess.retryBeforeTools = retryableBeforeTools(
          result.stdout,
          error.localProcess
        )
      }
      throw error
    }
    return result.stdout
  }
}

export function writeReport(path, report) {
  const temporary = `${path}.${randomUUID()}.tmp`
  const fd = openSync(temporary, 'wx', 0o600)
  try {
    writeFileSync(fd, JSON.stringify(report, null, 2))
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
  renameSync(temporary, path)
}

export function readReport(path) {
  return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null
}

export async function publishReport(report, path, command) {
  if (report.published) {
    return
  }
  const outcome = reportOutcome(report)
  if (outcome === 'LOCAL_READY' && report.localArtifact) {
    verifyLocalArtifact(report.localValidation.root, report.localArtifact, report.sha)
  }
  const body = [
    'DEVCREW_LOCAL_CODEX_RESULT_V1',
    `Task: ${report.id}`,
    `SHA: ${report.sha}`,
    ...(report.workerSha ? [`Worker SHA: ${report.workerSha}`] : []),
    `Result: ${outcome}`,
    ...(report.outcome === 'LOCAL_READY'
      ? [
          'Validation: local checks only; full typechecks pending',
          `Local source tree: ${report.localValidation.tree}`,
          `Local scope paths: ${report.localValidation.paths.join(', ')}`,
          ...(report.localArtifact
            ? [`Local patch SHA256: ${report.localArtifact.patchSha256}`]
            : [])
        ]
      : []),
    `Failed steps: ${
      report.steps
        .filter((step) => !step.passed)
        .map((step) => step.name)
        .join(', ') || 'none'
    }`,
    ...(report.pr ? [`Draft PR: ${report.pr}`] : []),
    ...(report.typecheckCiPending && !report.typecheckCi
      ? [
          `CI request: ${report.typecheckCiPending.requestId}`,
          `CI stage: ${report.typecheckCiPending.stage}`,
          `CI snapshot SHA: ${report.typecheckCiPending.snapshotSha}`,
          ...(report.typecheckCiPending.runId
            ? [
                `CI run: https://github.com/${report.typecheckCiPending.repository}/actions/runs/${report.typecheckCiPending.runId}`
              ]
            : [])
        ]
      : []),
    ...(report.typecheckCi
      ? [
          `Isolated CI: https://github.com/${report.typecheckCi.repository ?? 'Guan21/devcrew-private'}/actions/runs/${report.typecheckCi.runId}/job/${report.typecheckCi.jobId}`,
          `CI source SHA: ${report.typecheckCi.sourceSha}`,
          `CI source tree: ${report.typecheckCi.sourceTree}`,
          `CI workflow SHA: ${report.typecheckCi.workflowSha}`
        ]
      : []),
    ...failureReceiptLines(report.steps),
    ...testDiagnosticReceiptLines(report.steps),
    ...auditReceiptLines(report),
    ...(report.recovery?.length
      ? [`Model attempt events: ${report.recovery.length}; bounded recovery within this task.`]
      : []),
    ...(report.diagnosis
      ? [
          `Diagnostic target: ${report.diagnosis.targetId}`,
          `Target Worker SHA: ${report.diagnosis.targetWorkerSha ?? 'unknown'}`,
          'Diagnostic result only; target remains failed and is never replayed.',
          ...failureReceiptLines(report.diagnosis.steps),
          ...testDiagnosticReceiptLines(report.diagnosis.steps)
        ]
      : []),
    'Execution host: local worker. Raw logs remain local; no merge or activation.'
  ].join('\n')
  // Retry delivery without repeating Codex or checks; exact body matching handles lost responses.
  const rows = JSON.parse(
    await command('gh', [
      'api',
      'repos/Guan21/devcrew-private/issues/20/comments?per_page=100',
      '--paginate',
      '--slurp'
    ])
  )
  const existing = rows
    .flat()
    .some((comment) => comment.user?.login === 'Guan21' && comment.body === body)
  if (!existing) {
    await command(
      'gh',
      [
        'api',
        '--method',
        'POST',
        'repos/Guan21/devcrew-private/issues/20/comments',
        '--input',
        '-'
      ],
      undefined,
      JSON.stringify({ body })
    )
  }
  report.published = true
  writeReport(path, report)
}

export function acquireWorkerLock(home) {
  mkdirSync(home, { recursive: true })
  const lock = join(home, 'worker.lock')
  mkdirSync(lock)
  return lock
}

export async function workerLockDirectory(root, command) {
  const common = (await command('git', ['rev-parse', '--git-common-dir'], root)).trim()
  if (!common) {
    throw new Error('Shared Git directory unavailable')
  }
  return join(realpathSync(resolve(root, common)), 'devcrew-local-codex')
}
