import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { prepareCiSource } from './devcrew-local-codex-ci-source.mjs'

it('pins only the authorized repair without changing HEAD or the real index', async () => {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-ci-source-'))
  const git = (args, env) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env }
    })
  const file = 'src/shared/source.ts'
  let pushed
  try {
    git(['init', '--quiet'])
    mkdirSync(join(root, 'src/shared'), { recursive: true })
    writeFileSync(join(root, file), 'export const value = 1\n')
    git(['add', '--', file])
    git([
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
      'Fixture'
    ])
    const sha = git(['rev-parse', 'HEAD']).trim()
    writeFileSync(join(root, file), 'export const value = 2\n')
    writeFileSync(join(root, 'unrelated.txt'), 'must not be staged')
    const command = async (binary, args, _cwd, _input, _timeout, env) => {
      if (binary === 'git' && args.includes('push')) {
        pushed = args.at(-1).split(':')[0]
        expect(args.at(-2)).toBe('https://github.com/Guan21/devcrew-private.git')
        return ''
      }
      if (binary === 'git') {
        return git(args.slice(2), env)
      }
      if (args[1].endsWith('/actions/permissions')) {
        return '{"enabled":false}'
      }
      if (args[1].includes('/git/commits/')) {
        return JSON.stringify({
          sha: pushed,
          tree: { sha: git(['rev-parse', `${pushed}^{tree}`]).trim() },
          parents: [{ sha }]
        })
      }
      return '{"id":1434522399,"private":true}'
    }
    const task = { mode: 'repair', publish: true, sha, files: [file] }
    await expect(
      prepareCiSource(task, ['unrelated.txt'], root, root, root, command)
    ).rejects.toThrow(/explicitly authorized/)
    expect(pushed).toBeUndefined()
    const snapshot = await prepareCiSource(task, [file], root, root, root, command)
    expect(snapshot.sha).toBe(pushed)
    expect(git(['diff', '--name-only', sha, pushed]).trim()).toBe(file)
    expect(git(['show', `${pushed}:${file}`])).toBe('export const value = 2\n')
    expect(git(['rev-parse', 'HEAD']).trim()).toBe(sha)
    expect(git(['diff', '--cached', '--name-only'])).toBe('')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
