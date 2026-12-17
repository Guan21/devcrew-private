import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'

export const contractFile = 'contract.ts'

function canonical(path) {
  assert(isAbsolute(path))
  assert.equal(relative(path, realpathSync.native(path)), '')
}

function singleFile(path) {
  const stat = lstatSync(path)
  assert(stat.isFile() && stat.nlink === 1 && stat.size <= 4096)
  canonical(path)
  return stat
}

// Only the disposable repo and its own linked worker checkout may supply this fixture.
export function seedContract(root) {
  canonical(root)
  assert.match(basename(root), /^harness-steps-[a-zA-Z0-9]{6}$/)
  const repo = join(root, 'repo')
  canonical(repo)
  const source = `export interface DevCrewInstallContract { priority: string } // ${randomUUID()}`
  writeFileSync(join(repo, contractFile), source, { flag: 'wx' })
  return (worktree) => {
    canonical(worktree)
    const marker = join(worktree, '.git')
    singleFile(marker)
    const match = /^gitdir: ([^\r\n]+)$/.exec(readFileSync(marker, 'utf8').trimEnd())
    assert(match)
    const admin = match[1]
    canonical(admin)
    assert.equal(relative(join(repo, '.git', 'worktrees'), dirname(admin)), '')
    const backlink = join(admin, 'gitdir')
    singleFile(backlink)
    const recorded = readFileSync(backlink, 'utf8').trimEnd()
    assert(isAbsolute(recorded))
    assert.equal(relative(marker, recorded), '')

    const file = join(worktree, contractFile)
    const original = singleFile(file)
    const fd = openSync(file, 'r+')
    try {
      const current = fstatSync(fd)
      assert(current.dev === original.dev && current.ino === original.ino && current.nlink === 1)
      assert.equal(readFileSync(fd, 'utf8'), source)
      assert.equal(writeSync(fd, 'number', source.indexOf('string'), 'utf8'), 6)
    } finally {
      closeSync(fd)
    }
    assert.equal(readFileSync(file, 'utf8'), source.replace('priority: string', 'priority: number'))
  }
}
