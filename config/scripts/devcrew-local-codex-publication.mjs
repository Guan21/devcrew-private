import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'

function internalDirectory(parent, name, create = false) {
  const path = join(parent, name)
  const state = lstatSync(path, { throwIfNoEntry: false })
  if (state && (!state.isDirectory() || state.isSymbolicLink())) {
    throw new Error('Publication runtime directory is not an owned regular directory')
  }
  if (!state && create) {
    mkdirSync(path)
  }
  return path
}

function requireEnabledHuskyStartup() {
  if (process.env.HUSKY === '0') {
    throw new Error('Publication refuses disabled Husky hooks')
  }
  const config = process.env.XDG_CONFIG_HOME || join(process.env.HOME ?? homedir(), '.config')
  if (
    !isAbsolute(config) ||
    (process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(config))
  ) {
    throw new Error('Unsupported Husky startup location; existing policy was not changed')
  }
  // A host startup script can skip the original hook while its wrapper exits zero.
  if (lstatSync(join(config, 'husky', 'init.sh'), { throwIfNoEntry: false })) {
    throw new Error('Custom Husky startup script blocks automatic publication')
  }
}

async function requireOriginalHookPolicy(worktree, command) {
  requireEnabledHuskyStartup()
  const path = (await command('git', ['-C', worktree, 'config', '--get', 'core.hooksPath'])).trim()
  if (path !== '.husky/_') {
    throw new Error('Unsupported hook configuration; existing hook policy was not changed')
  }
}

export async function preparePublicationHooks(worktree, command) {
  requireEnabledHuskyStartup()
  const packageJson = JSON.parse(readFileSync(join(worktree, 'package.json'), 'utf8'))
  if (
    packageJson.scripts?.prepare !== 'husky' ||
    packageJson.scripts.preprepare ||
    packageJson.scripts.postprepare
  ) {
    throw new Error('Publication requires the reviewed Husky-only prepare script')
  }
  await requireOriginalHookPolicy(worktree, command)
  const hooks = internalDirectory(worktree, '.husky')
  const runtime = internalDirectory(hooks, '_')
  if (lstatSync(runtime, { throwIfNoEntry: false })) {
    throw new Error('Publication requires a fresh generated hook runtime')
  }
  mkdirSync(runtime, { mode: 0o700 })
  const state = internalDirectory(worktree, '.context', true)
  const home = internalDirectory(state, 'devcrew-local-codex-publication', true)
  const config = join(home, 'prepare.config')
  writeFileSync(config, '', { flag: 'wx', mode: 0o600 })
  // Husky writes its generated wrappers, while its git-config write stays task-local.
  await command('corepack', ['pnpm', 'run', 'prepare'], worktree, undefined, 120_000, {
    GIT_CONFIG: config
  })
  await requireOriginalHookPolicy(worktree, command)
  for (const path of ['.husky/pre-commit', '.husky/_/pre-commit', '.husky/_/h']) {
    const file = join(worktree, path)
    if (
      !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      !realpathSync(file).startsWith(`${realpathSync(worktree)}${sep}`)
    ) {
      throw new Error('Original pre-commit hook runtime is missing or unsafe')
    }
  }
  return home
}

export function requirePreCommitTrace(path) {
  if (lstatSync(path).size > 5 * 1024 * 1024) {
    throw new Error('Commit trace exceeds evidence bound')
  }
  const events = readFileSync(path, 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const starts = events.filter(
    (event) =>
      event.event === 'child_start' &&
      event.child_class === 'hook' &&
      event.hook_name === 'pre-commit'
  )
  if (
    starts.length !== 1 ||
    starts[0].argv?.[0]?.replaceAll('\\', '/') !== '.husky/_/pre-commit' ||
    !events.some(
      (event) =>
        event.event === 'child_exit' &&
        event.sid === starts[0].sid &&
        event.child_id === starts[0].child_id &&
        event.code === 0
    )
  ) {
    throw new Error('Successful pre-commit hook execution was not observed')
  }
}

export function parsePaths(output) {
  return output.split('\0').filter(Boolean)
}

export async function changedPaths(git) {
  return [
    ...new Set([
      ...parsePaths(await git('diff', '--name-only', '-z', 'HEAD', '--')),
      ...parsePaths(await git('ls-files', '-o', '--exclude-standard', '-z'))
    ])
  ].sort()
}

export async function sourceFingerprint(worktree, paths) {
  const prefix = `${realpathSync(worktree)}${sep}`
  for (const path of paths) {
    const file = join(worktree, path)
    if (existsSync(file) && (!lstatSync(file).isFile() || !realpathSync(file).startsWith(prefix))) {
      throw new Error('Validation source must be a regular file inside the worktree')
    }
  }
  return createHash('sha256')
    .update(
      JSON.stringify(
        paths.map((path) => [
          path,
          existsSync(join(worktree, path))
            ? createHash('sha256')
                .update(readFileSync(join(worktree, path)))
                .digest('hex')
            : null
        ])
      )
    )
    .digest('hex')
}

export async function publishDraft(
  task,
  worktree,
  command,
  verifiedFingerprint,
  allPaths,
  testedTree
) {
  const git = (...args) => command('git', ['-C', worktree, ...args])
  const paths = await changedPaths(git)
  if (paths.length === 0) {
    return null
  }
  if (!task.publish || !paths.every((path) => task.files.includes(path))) {
    throw new Error('Changes exceed the explicit publication allowlist')
  }
  const remote = (await git('remote', 'get-url', 'origin')).trim()
  if (
    !/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)Guan21\/devcrew-private(?:\.git)?$/.test(
      remote
    )
  ) {
    throw new Error('Publication remote differs from the private repository')
  }
  const repository = JSON.parse(await command('gh', ['api', 'repos/Guan21/devcrew-private']))
  if (repository.private !== true || repository.full_name !== 'Guan21/devcrew-private') {
    throw new Error('Publication requires the pinned private repository')
  }
  if (
    (await git('rev-parse', 'HEAD')).trim() !== task.sha ||
    (await sourceFingerprint(worktree, allPaths)) !== verifiedFingerprint
  ) {
    throw new Error('Source changed after successful validation')
  }
  const home = await preparePublicationHooks(worktree, command)
  requireExternalOmxState(worktree)
  await git('add', '--', ...paths)
  const tree = (await git('write-tree')).trim()
  if (task.typecheck === 'isolated-ci' && tree !== testedTree) {
    throw new Error('Draft tree differs from the tree checked by isolated CI')
  }
  const trace = join(home, 'commit-trace.jsonl')
  writeFileSync(trace, '', { flag: 'wx', mode: 0o600 })
  const message = [
    `Preserve the validated Owner repair for ${task.id}`,
    '',
    `Owner task ${task.id}; validated parent ${task.sha}.`,
    '',
    'Constraint: Commit only the explicit Owner file allowlist',
    'Confidence: high',
    'Scope-risk: narrow',
    'Directive: Preserve the validated tree and original commit hooks',
    'Tested: Worker deterministic tests, typechecks, lint, format and scanner',
    'Not-tested: Installed native E2E or production readiness',
    'Related: https://github.com/Guan21/devcrew-private/issues/20'
  ].join('\n')
  await requireOriginalHookPolicy(worktree, command)
  await command('git', ['-C', worktree, 'commit', '-m', message], worktree, undefined, 120_000, {
    GIT_TRACE2_EVENT: trace
  })
  requirePreCommitTrace(trace)
  await requireOriginalHookPolicy(worktree, command)
  requireExternalOmxState(worktree)
  if (
    (await git('rev-parse', 'HEAD^{tree}')).trim() !== tree ||
    (await git('rev-parse', 'HEAD^')).trim() !== task.sha ||
    (await git('status', '--porcelain')).trim() ||
    (await sourceFingerprint(worktree, allPaths)) !== verifiedFingerprint
  ) {
    throw new Error('Commit hook or concurrent process changed the validated tree')
  }
  const base = (await git('ls-remote', '--heads', 'origin', `refs/heads/${task.branch}`)).trim()
  if (base.split(/\s/)[0] !== task.sha) {
    throw new Error('Draft base advanced during validation')
  }
  const branch = `fix/local-codex-${task.id}`
  const sha = (await git('rev-parse', 'HEAD')).trim()
  const existing = (await git('ls-remote', '--heads', 'origin', `refs/heads/${branch}`)).trim()
  if (existing && existing.split(/\s/)[0] !== sha) {
    throw new Error('Publication branch already exists')
  }
  requireExternalOmxState(worktree)
  await git('push', 'origin', `${sha}:refs/heads/${branch}`)
  const body = [
    `Owner task: ${task.id}; pinned parent: ${task.sha}.`,
    task.typecheck === 'isolated-ci'
      ? 'Worker local checks and isolated CI typechecks passed; the committed tree matches the CI snapshot.'
      : 'Worker offline checks passed before publication; committed tree matches the validated bytes.',
    'Draft review with verified isolated CI results. Integration and release approval remain separate.',
    'See Private Issue #20 for the automatic status.'
  ].join('\n\n')
  return (
    await command(
      'gh',
      [
        'pr',
        'create',
        '--repo',
        'Guan21/devcrew-private',
        '--draft',
        '--base',
        task.branch,
        '--head',
        branch,
        '--title',
        `fix(local-codex): ${task.id}`,
        '--body-file',
        '-'
      ],
      undefined,
      body
    )
  ).trim()
}
