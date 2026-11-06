import { createHash } from 'node:crypto'
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  rmdirSync,
  writeFileSync
} from 'node:fs'
import { join, resolve } from 'node:path'
import { requireExternalOmxState } from './devcrew-local-codex-execution.mjs'
import { changedPaths, parsePaths, sourceFingerprint } from './devcrew-local-codex-publication.mjs'

const SHA = /^[0-9a-f]{40}$/
const SOURCE = /^src\/(?:main|preload|renderer|shared)\/[a-zA-Z0-9_./-]+\.tsx?$/
const safePath = (path) =>
  typeof path === 'string' &&
  /^[a-zA-Z0-9_./-]+$/.test(path) &&
  path.split('/').every((part) => part && part !== '.' && part !== '..')

function ownedDirectory(parent, name) {
  const path = join(parent, name)
  const state = lstatSync(path, { throwIfNoEntry: false })
  if (state && (!state.isDirectory() || state.isSymbolicLink())) {
    throw new Error('Local artifact metadata requires a regular directory')
  }
  if (!state) {
    mkdirSync(path, { mode: 0o700 })
  }
  return path
}

function exclusiveWrite(path, value) {
  const fd = openSync(path, 'wx', 0o600)
  try {
    writeFileSync(fd, value, 'utf8')
    fsyncSync(fd)
  } finally {
    closeSync(fd)
  }
}

export function verifyLocalArtifact(root, artifact, parentSha) {
  const keys = [
    'taskId',
    'path',
    'tree',
    'parentSha',
    'workerSha',
    'files',
    'fingerprint',
    'patchSha256'
  ]
  if (
    !artifact ||
    Object.keys(artifact).sort().join(',') !== [...keys].sort().join(',') ||
    !/^[a-z0-9][a-z0-9-]{2,63}$/.test(artifact.taskId) ||
    artifact.parentSha !== parentSha ||
    !SHA.test(parentSha) ||
    !SHA.test(artifact.tree) ||
    !SHA.test(artifact.workerSha) ||
    !/^[0-9a-f]{64}$/.test(artifact.fingerprint) ||
    !/^[0-9a-f]{64}$/.test(artifact.patchSha256) ||
    !Array.isArray(artifact.files) ||
    artifact.files.length < 1 ||
    artifact.files.length > 20 ||
    new Set(artifact.files).size !== artifact.files.length ||
    artifact.files.some((path) => !safePath(path) || !SOURCE.test(path)) ||
    JSON.stringify(artifact.files) !== JSON.stringify([...artifact.files].sort())
  ) {
    throw new Error('Recorded local artifact identity is invalid')
  }
  let directory = resolve(root)
  for (const part of ['.context', 'devcrew-local-artifacts', artifact.taskId]) {
    directory = join(directory, part)
    const state = lstatSync(directory, { throwIfNoEntry: false })
    if (!state?.isDirectory() || state.isSymbolicLink()) {
      throw new Error('Recorded local artifact directory is missing or unsafe')
    }
  }
  const patch = join(directory, 'repair.patch')
  const manifest = join(directory, 'artifact.json')
  if (typeof artifact.path !== 'string' || resolve(artifact.path) !== patch) {
    throw new Error('Recorded local artifact path differs from the owned task directory')
  }
  for (const path of [patch, manifest]) {
    const state = lstatSync(path, { throwIfNoEntry: false })
    const limit = path === patch ? 10 * 1024 * 1024 : 64 * 1024
    if (!state?.isFile() || state.isSymbolicLink() || state.nlink !== 1 || state.size > limit) {
      throw new Error('Recorded local artifact file is missing or unsafe')
    }
  }
  const metadata = JSON.parse(readFileSync(manifest, 'utf8'))
  if (
    Object.keys(metadata).sort().join(',') !== [...keys].sort().join(',') ||
    keys.some((key) => JSON.stringify(metadata[key]) !== JSON.stringify(artifact[key])) ||
    createHash('sha256').update(readFileSync(patch)).digest('hex') !== artifact.patchSha256
  ) {
    throw new Error('Recorded local artifact content or metadata changed')
  }
  return true
}

export async function saveLocalArtifact(
  task,
  root,
  worktree,
  command,
  verifiedFingerprint,
  allPaths
) {
  if (
    task.mode !== 'repair' ||
    task.typecheck !== 'deferred' ||
    task.publish !== false ||
    !/^[a-z0-9][a-z0-9-]{2,63}$/.test(task.id) ||
    !SHA.test(task.sha) ||
    !SHA.test(task.workerSha) ||
    !Array.isArray(task.files) ||
    task.files.length < 1 ||
    task.files.length > 20 ||
    new Set(task.files).size !== task.files.length ||
    task.files.some((path) => !safePath(path) || !SOURCE.test(path)) ||
    !Array.isArray(allPaths) ||
    allPaths.some((path) => !safePath(path))
  ) {
    throw new Error('Local artifact requires an explicitly authorized deferred repair')
  }
  requireExternalOmxState(root)
  requireExternalOmxState(worktree)
  const git = (...args) => command('git', ['-C', root, ...args])
  const sourceGit = (...args) => command('git', ['-C', worktree, ...args])
  const common = async (directory, run) =>
    realpathSync(resolve(directory, (await run('rev-parse', '--git-common-dir')).trim()))
  if ((await common(root, git)) !== (await common(worktree, sourceGit))) {
    throw new Error('Local artifact source belongs to a different Git repository')
  }
  const unchanged = async () =>
    (await git('rev-parse', 'HEAD')).trim() === task.workerSha &&
    (await sourceGit('rev-parse', 'HEAD')).trim() === task.sha &&
    (await sourceFingerprint(worktree, allPaths)) === verifiedFingerprint
  if (!(await unchanged())) {
    throw new Error('Local artifact source changed after validation or fingerprint differs')
  }
  const files = await changedPaths(sourceGit)
  if (
    files.some((path) => !task.files.includes(path) || !allPaths.includes(path)) ||
    files.some((path) => !existsSync(join(worktree, path)))
  ) {
    throw new Error('Local artifact edits exceed the authorized allowlist')
  }
  if (files.length === 0) {
    return null
  }
  if (files.some((path) => readFileSync(join(worktree, path)).includes(0))) {
    throw new Error('Local artifact source must be text')
  }
  const home = ownedDirectory(ownedDirectory(root, '.context'), 'devcrew-local-artifacts')
  const temporary = mkdtempSync(join(home, 'index-'))
  const index = join(temporary, 'index')
  const indexed = (...args) =>
    command('git', ['-C', root, '--work-tree', worktree, ...args], root, undefined, 120_000, {
      GIT_INDEX_FILE: index
    })
  try {
    await indexed('read-tree', task.sha)
    await indexed('--literal-pathspecs', 'add', '--', ...files)
    const staged = parsePaths(
      await indexed('diff', '--cached', '--name-only', '-z', task.sha)
    ).sort()
    if (JSON.stringify(staged) !== JSON.stringify(files)) {
      throw new Error('Local artifact index differs from the authorized edits')
    }
    const tree = (await indexed('write-tree')).trim()
    const patch = await indexed(
      'diff',
      '--cached',
      '--binary',
      '--full-index',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      task.sha,
      '--',
      ...files
    )
    if (!SHA.test(tree) || !patch || Buffer.byteLength(patch, 'utf8') > 10 * 1024 * 1024) {
      throw new Error('Local artifact patch is missing or exceeds its evidence bound')
    }
    requireExternalOmxState(root)
    requireExternalOmxState(worktree)
    if (
      !(await unchanged()) ||
      JSON.stringify(await changedPaths(sourceGit)) !== JSON.stringify(files)
    ) {
      throw new Error('Local artifact source changed while preparing the patch')
    }
    const directory = join(home, task.id)
    mkdirSync(directory, { mode: 0o700 })
    const artifact = {
      taskId: task.id,
      path: join(directory, 'repair.patch'),
      tree,
      parentSha: task.sha,
      workerSha: task.workerSha,
      files,
      fingerprint: verifiedFingerprint,
      patchSha256: createHash('sha256').update(patch).digest('hex')
    }
    exclusiveWrite(artifact.path, patch)
    exclusiveWrite(join(directory, 'artifact.json'), `${JSON.stringify(artifact, null, 2)}\n`)
    verifyLocalArtifact(root, artifact, task.sha)
    return artifact
  } finally {
    rmSync(index, { force: true })
    rmSync(`${index}.lock`, { force: true })
    rmdirSync(temporary)
  }
}
