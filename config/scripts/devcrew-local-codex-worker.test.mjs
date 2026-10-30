import { describe, expect, it } from 'vitest'
import { parseTrustedTask, selectPendingTasks } from './devcrew-local-codex-worker.mjs'

const task = {
  branch: 'fix/116-g2c6-add-repo-prepublication-feature-off',
  goal: 'Inspect and validate the offline G2 selected-PR regression tests.',
  id: 'g2-offline-qa-pilot',
  mode: 'qa',
  sha: '2c03e814773c5c653dffe15b3298e26dfad6af8a'
}

function ownerComment(fields = task, options = {}) {
  return {
    user: { login: 'Guan21' },
    author_association: 'OWNER',
    body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${JSON.stringify(fields)}`,
    ...options
  }
}

describe('local Codex worker task boundaries', () => {
  it('accepts exact owner-authored immutable SHA task', () => {
    expect(parseTrustedTask(ownerComment())).toEqual(task)
  })

  it('ignores nonowner, nonowner association and ordinary issue comments', () => {
    expect(parseTrustedTask(ownerComment(task, { user: { login: 'attacker' } }))).toBeNull()
    expect(parseTrustedTask(ownerComment(task, { author_association: 'CONTRIBUTOR' }))).toBeNull()
    expect(parseTrustedTask(ownerComment(task, { body: 'Please run everything' }))).toBeNull()
  })

  it('rejects unsafe branches, unsupported modes, mutable refs and malformed tasks', () => {
    for (const change of [
      { branch: 'main' },
      { branch: 'company-work' },
      { branch: '../work' },
      { sha: 'HEAD' },
      { mode: 'deploy' },
      { id: '../escape' },
      { goal: 'short' },
      { extra: 'unexpected' }
    ]) {
      expect(() => parseTrustedTask(ownerComment({ ...task, ...change }))).toThrow()
    }
    expect(() =>
      parseTrustedTask(
        ownerComment(task, {
          body: 'DEVCREW_LOCAL_CODEX_TASK_V1\n{'
        })
      )
    ).toThrow()
  })

  it('deduplicates task IDs and avoids replay after a recorded result', () => {
    const duplicate = ownerComment(task)
    const another = ownerComment({ ...task, id: 'second-pilot-task' })
    expect(
      selectPendingTasks([duplicate, duplicate, another], new Set()).map((value) => value.id)
    ).toEqual([task.id, 'second-pilot-task'])
    expect(
      selectPendingTasks([duplicate, another], new Set([task.id])).map((value) => value.id)
    ).toEqual(['second-pilot-task'])
  })

  it('rejects excessively long task text and missing source SHA', () => {
    expect(() => parseTrustedTask(ownerComment({ ...task, sha: '' }))).toThrow()
    expect(() =>
      parseTrustedTask(
        ownerComment(task, { body: `DEVCREW_LOCAL_CODEX_TASK_V1\n${' '.repeat(7100)}` })
      )
    ).toThrow()
  })
})
