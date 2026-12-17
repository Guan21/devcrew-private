import assert from 'node:assert/strict'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { seedContract, contractFile } from './harness-contract.mjs'

function fixture(t) {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), 'harness-steps-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const repo = join(root, 'repo')
  const worktree = join(root, 'linked')
  const admin = join(repo, '.git', 'worktrees', 'linked')
  mkdirSync(admin, { recursive: true })
  mkdirSync(worktree)
  const marker = join(worktree, '.git')
  const backlink = join(admin, 'gitdir')
  writeFileSync(marker, `gitdir: ${admin}\n`)
  writeFileSync(backlink, `${marker}\n`)
  const edit = seedContract(root)
  const file = join(worktree, contractFile)
  const source = readFileSync(join(repo, contractFile), 'utf8')
  writeFileSync(file, source)
  return { root, repo, file, worktree, marker, backlink, source, edit }
}

test('only the seeded interface changes and the edit cannot be replayed', (t) => {
  const { root, repo, edit, worktree, file, source } = fixture(t)
  assert.throws(() => seedContract(root))
  assert.match(source, /export interface DevCrewInstallContract/)
  edit(worktree)
  assert.equal(readFileSync(file, 'utf8'), source.replace('priority: string', 'priority: number'))
  assert.equal(readFileSync(join(repo, contractFile), 'utf8'), source)
  assert.throws(() => edit(worktree))
})

for (const reason of ['foreign checkout', 'foreign backlink', 'changed contents', 'hard link']) {
  test(`reject contract edit with ${reason}`, (t) => {
    const f = fixture(t)
    if (reason === 'foreign checkout') {
      writeFileSync(f.marker, `gitdir: ${f.root}\n`)
    }
    if (reason === 'foreign backlink') {
      writeFileSync(f.backlink, `${join(f.repo, '.git')}\n`)
    }
    if (reason === 'changed contents') {
      writeFileSync(f.file, f.source.replace('priority', 'unrelated'))
    }
    if (reason === 'hard link') {
      linkSync(f.file, join(f.root, 'protected.ts'))
    }
    const before = readFileSync(f.file, 'utf8')
    assert.throws(() => f.edit(f.worktree))
    assert.equal(readFileSync(f.file, 'utf8'), before)
  })
}
