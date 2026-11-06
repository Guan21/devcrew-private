import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { sourceFingerprint } from './devcrew-local-codex-publication.mjs'
import { saveLocalArtifact, verifyLocalArtifact } from './devcrew-local-codex-local-artifact.mjs'

const fixtures = []
afterEach(() => {
  for (const home of fixtures.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'devcrew-local-artifact-'))
  fixtures.push(home)
  const root = join(home, 'worker')
  const worktree = join(home, 'source')
  mkdirSync(root)
  const run = (args, env, input) =>
    execFileSync('git', args, {
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, ...env },
      input
    })
  const git = (...args) => run(['-C', root, ...args])
  git('init', '--quiet')
  mkdirSync(join(root, 'src/shared'), { recursive: true })
  writeFileSync(join(root, 'src/shared/source.ts'), 'export const value = 1\n')
  git('add', '--', 'src/shared/source.ts')
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=.no-hooks',
    'commit',
    '-qm',
    'Prepare immutable source'
  )
  const sha = git('rev-parse', 'HEAD').trim()
  git('worktree', 'add', '--detach', worktree, sha)
  const files = ['src/shared/source.ts', 'src/shared/added.ts']
  writeFileSync(join(worktree, files[0]), 'export const value = 2\n')
  writeFileSync(join(worktree, files[1]), 'export const added = true\n')
  const calls = []
  const command = async (program, args, _cwd, input, _timeout, env) => {
    calls.push({ program, args })
    if (
      program !== 'git' ||
      args.some((arg) => ['commit', 'commit-tree', 'push', 'fetch'].includes(arg))
    ) {
      throw new Error('Unexpected remote or commit action')
    }
    return run(args, env, input)
  }
  const task = {
    id: 'local-repair-fixture',
    mode: 'repair',
    typecheck: 'deferred',
    publish: false,
    files,
    sha,
    workerSha: sha
  }
  return { root, worktree, task, files, calls, command, run }
}

it('preserves an exact reviewable patch, including new files, without changing index or HEAD', async () => {
  const f = fixture()
  const fingerprint = await sourceFingerprint(f.worktree, f.files)
  f.run(['-C', f.worktree, 'add', '--', f.files[0]])
  const originalIndex = f.run(['-C', f.worktree, 'write-tree']).trim()
  const artifact = await saveLocalArtifact(
    f.task,
    f.root,
    f.worktree,
    f.command,
    fingerprint,
    f.files
  )
  const patch = readFileSync(artifact.path, 'utf8')
  expect(patch).toContain('export const value = 2')
  expect(patch).toContain('export const added = true')
  expect(artifact).toMatchObject({ parentSha: f.task.sha, files: [...f.files].sort(), fingerprint })
  expect(artifact.tree).toMatch(/^[0-9a-f]{40}$/)
  expect(artifact.patchSha256).toMatch(/^[0-9a-f]{64}$/)
  expect(verifyLocalArtifact(f.root, artifact, f.task.sha)).toBe(true)
  expect(f.run(['-C', f.worktree, 'write-tree']).trim()).toBe(originalIndex)
  expect(f.run(['-C', f.worktree, 'rev-parse', 'HEAD']).trim()).toBe(f.task.sha)
  expect(f.run(['-C', f.root, 'diff', '--cached', '--name-only'])).toBe('')
  const replay = join(fixtures.at(-1), 'replay')
  f.run(['-C', f.root, 'worktree', 'add', '--detach', replay, f.task.sha])
  f.run(['-C', replay, 'apply', '--index', artifact.path])
  expect(f.run(['-C', replay, 'write-tree']).trim()).toBe(artifact.tree)
})

it('rejects source drift and outside-allowlist edits before writing an artifact', async () => {
  const f = fixture()
  const fingerprint = await sourceFingerprint(f.worktree, f.files)
  writeFileSync(join(f.worktree, f.files[0]), 'export const value = 3\n')
  await expect(
    saveLocalArtifact(f.task, f.root, f.worktree, f.command, fingerprint, f.files)
  ).rejects.toThrow(/changed|fingerprint/i)
  const current = await sourceFingerprint(f.worktree, f.files)
  writeFileSync(join(f.worktree, 'unrelated.txt'), 'outside scope')
  await expect(
    saveLocalArtifact(f.task, f.root, f.worktree, f.command, current, f.files)
  ).rejects.toThrow(/allowlist|authorized/i)
})

it('rejects cloud/publication tasks and unsafe metadata directories', async () => {
  const f = fixture()
  const fingerprint = await sourceFingerprint(f.worktree, f.files)
  for (const extra of [{ publish: true }, { typecheck: 'isolated-ci' }, { id: '../escape' }]) {
    await expect(
      saveLocalArtifact(
        { ...f.task, ...extra },
        f.root,
        f.worktree,
        f.command,
        fingerprint,
        f.files
      )
    ).rejects.toThrow()
  }
  const outside = join(fixtures.at(-1), 'outside')
  mkdirSync(outside)
  symlinkSync(outside, join(f.root, '.context'), 'junction')
  await expect(
    saveLocalArtifact(f.task, f.root, f.worktree, f.command, fingerprint, f.files)
  ).rejects.toThrow(/directory|regular|unsafe/i)
  expect(readdirSync(outside)).toEqual([])
})

it('refuses to overwrite existing task artifacts', async () => {
  const f = fixture()
  const fingerprint = await sourceFingerprint(f.worktree, f.files)
  const artifact = await saveLocalArtifact(
    f.task,
    f.root,
    f.worktree,
    f.command,
    fingerprint,
    f.files
  )
  const before = readFileSync(artifact.path)
  await expect(
    saveLocalArtifact(f.task, f.root, f.worktree, f.command, fingerprint, f.files)
  ).rejects.toThrow(/exist|record|overwrite/i)
  expect(readFileSync(artifact.path)).toEqual(before)
})

it('rejects missing, modified or redirected patch evidence', async () => {
  const f = fixture()
  const artifact = await saveLocalArtifact(
    f.task,
    f.root,
    f.worktree,
    f.command,
    await sourceFingerprint(f.worktree, f.files),
    f.files
  )
  expect(() =>
    verifyLocalArtifact(f.root, { ...artifact, path: join(f.root, 'other.patch') }, f.task.sha)
  ).toThrow(/path/)
  expect(() => verifyLocalArtifact(f.root, artifact, 'a'.repeat(40))).toThrow(/identity/)
  const before = readFileSync(artifact.path)
  writeFileSync(artifact.path, 'tampered patch')
  expect(() => verifyLocalArtifact(f.root, artifact, f.task.sha)).toThrow(/changed/)
  writeFileSync(artifact.path, before)
  rmSync(artifact.path)
  expect(() => verifyLocalArtifact(f.root, artifact, f.task.sha)).toThrow(/missing|unsafe/)
})

it('requires the manifest to agree with the parent-owned artifact receipt', async () => {
  const f = fixture()
  const artifact = await saveLocalArtifact(
    f.task,
    f.root,
    f.worktree,
    f.command,
    await sourceFingerprint(f.worktree, f.files),
    f.files
  )
  const manifest = join(artifact.path, '..', 'artifact.json')
  writeFileSync(manifest, JSON.stringify({ ...artifact, tree: 'b'.repeat(40) }))
  expect(() => verifyLocalArtifact(f.root, artifact, f.task.sha)).toThrow(/changed/)
})

it('rejects binary bytes in an otherwise allowlisted source path', async () => {
  const f = fixture()
  writeFileSync(join(f.worktree, f.files[0]), Buffer.from([0, 1, 2]))
  await expect(
    saveLocalArtifact(
      f.task,
      f.root,
      f.worktree,
      f.command,
      await sourceFingerprint(f.worktree, f.files),
      f.files
    )
  ).rejects.toThrow(/text/)
})
