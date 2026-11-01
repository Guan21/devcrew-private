import {
  closeSync,
  existsSync,
  fsyncSync,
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

export async function createCommandRunner(root) {
  const { runProcess } = await loadProcessTransport(root)
  return async (name, args, cwd = root, input, timeoutMs = 120_000, env = {}) => {
    const result = await runProcess({
      program: name === 'node' ? process.execPath : resolveProgram(name),
      args:
        name === 'git' && process.platform === 'win32'
          ? ['-c', 'core.longpaths=true', ...args]
          : args,
      cwd,
      input,
      env: { ...process.env, ...env, ORCA_BACKGROUND_LAUNCH: '1' },
      timeoutMs,
      maxOutputBytes: 5 * 1024 * 1024,
      terminationBarrier: true
    })
    if (result.timedOut || result.outputTruncated || result.code !== 0) {
      const error = new Error(`Command failed: ${name}`)
      error.localOutput = `${result.stdout}\n${result.stderr}`.slice(-4000)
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
  const body = [
    'DEVCREW_LOCAL_CODEX_RESULT_V1',
    `Task: ${report.id}`,
    `SHA: ${report.sha}`,
    ...(report.workerSha ? [`Worker SHA: ${report.workerSha}`] : []),
    `Result: ${report.passed ? 'PASS' : 'FAIL'}`,
    `Failed steps: ${
      report.steps
        .filter((step) => !step.passed)
        .map((step) => step.name)
        .join(', ') || 'none'
    }`,
    ...(report.pr ? [`Draft PR: ${report.pr}`] : []),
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
