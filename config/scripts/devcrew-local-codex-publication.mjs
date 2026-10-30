import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join, sep } from 'node:path'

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

export async function publishDraft(task, worktree, command, verifiedFingerprint, allPaths) {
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
  await git('add', '--', ...paths)
  const tree = (await git('write-tree')).trim()
  await git('commit', '-m', `fix(local-codex): ${task.id}`)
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
  await git('push', 'origin', `${sha}:refs/heads/${branch}`)
  const body = [
    `Owner task: ${task.id}; pinned parent: ${task.sha}.`,
    'Worker offline checks passed before publication; committed tree matches the validated bytes.',
    'Draft review only. No merge, Actions enablement, deployment or live Source activation.',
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
