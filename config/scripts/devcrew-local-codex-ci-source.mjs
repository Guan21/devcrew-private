import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'

const REPO = 'Guan21/devcrew-private'
const REPO_ID = 1434522399
const SHA = /^[0-9a-f]{40}$/

export async function prepareCiSource(
  task,
  paths,
  root,
  worktree,
  home,
  command,
  localOnly = false
) {
  const git = (...args) => command('git', ['-C', root, ...args])
  const originalTree = (await git('rev-parse', `${task.sha}^{tree}`)).trim()
  const head = (await command('git', ['-C', worktree, 'rev-parse', 'HEAD'])).trim()
  if (!SHA.test(originalTree) || head !== task.sha) {
    throw new Error('CI source is not at the pinned task commit')
  }
  if (paths.length === 0) {
    return { sha: task.sha, tree: originalTree }
  }
  if (
    task.mode !== 'repair' ||
    !task.publish ||
    !paths.every((path) => task.files.includes(path))
  ) {
    throw new Error('CI snapshot requires an explicitly authorized repair')
  }
  const directory = mkdtempSync(join(home, 'ci-index-'))
  const index = join(directory, 'index')
  const indexed = (...args) =>
    command('git', ['-C', root, '--work-tree', worktree, ...args], root, undefined, 120_000, {
      GIT_INDEX_FILE: index
    })
  try {
    await indexed('read-tree', task.sha)
    await indexed('--literal-pathspecs', 'add', '--', ...paths)
    const staged = (await indexed('diff', '--cached', '--name-only', '-z', task.sha))
      .split('\0')
      .filter(Boolean)
    if (staged.some((path) => !paths.includes(path))) {
      throw new Error('CI snapshot exceeds the authorized path list')
    }
    const tree = (await indexed('write-tree')).trim()
    if (!SHA.test(tree)) {
      throw new Error('Invalid CI snapshot tree')
    }
    if (tree === originalTree) {
      return { sha: task.sha, tree }
    }
    const sha = (
      await git(
        '-c',
        'user.name=DevCrew CI',
        '-c',
        'user.email=47747210+Guan21@users.noreply.github.com',
        'commit-tree',
        tree,
        '-p',
        task.sha,
        '-m',
        'Pin the authorized Worker repair for isolated typechecks\n\nConstraint: CI input only; final publication requires original commit hooks\nScope-risk: narrow'
      )
    ).trim()
    if (!SHA.test(sha)) {
      throw new Error('Invalid CI snapshot commit')
    }
    if (localOnly) {
      return { sha, tree }
    }
    const github = async (path = '') =>
      JSON.parse(await command('gh', ['api', `repos/${REPO}${path}`, '--hostname', 'github.com']))
    const repository = await github()
    const policy = await github('/actions/permissions')
    if (repository.id !== REPO_ID || repository.private !== true || policy.enabled !== false) {
      throw new Error('CI snapshot requires the pinned private repository with Actions off')
    }
    const ref = `refs/heads/ci/worker-source-${randomUUID()}`
    await git(
      '-c',
      'credential.helper=',
      '-c',
      'credential.helper=!gh auth git-credential',
      'push',
      `https://github.com/${REPO}.git`,
      `${sha}:${ref}`
    )
    const remote = await github(`/git/commits/${sha}`)
    if (
      remote.sha !== sha ||
      remote.tree?.sha !== tree ||
      remote.parents?.length !== 1 ||
      remote.parents[0].sha !== task.sha
    ) {
      throw new Error('Remote CI snapshot differs from the validated repair')
    }
    return { sha, tree }
  } finally {
    rmSync(index, { force: true })
    rmSync(`${index}.lock`, { force: true })
    rmdirSync(directory)
  }
}
