import { afterEach, expect, it, vi } from 'vitest'
import { createAgentPromptSubmissionRuntime } from './agent-prompt-submission-runtime-test-fixture'

vi.mock('../git/worktree', () => {
  const list = () =>
    Promise.resolve([
      {
        path: '/tmp/worktree-a',
        head: 'abc',
        branch: 'fixture',
        isBare: false,
        isMainWorktree: false
      }
    ])
  return { listWorktrees: vi.fn(list), listWorktreesStrict: vi.fn(list) }
})
afterEach(() => vi.useRealTimers())
it('retains the actual paste receipt when revoked before Enter', async () => {
  vi.useFakeTimers()
  const abort = new AbortController()
  const { runtime, handle, writes } = await createAgentPromptSubmissionRuntime(() => undefined)
  const afterWrite = vi.fn(() => {
    abort.abort()
  })
  const submission = runtime.sendTerminalAgentPrompt(handle, 'fixed input', {
    signal: abort.signal,
    afterWrite
  })
  const rejected = expect(submission).rejects.toThrow()
  await vi.runAllTimersAsync()
  await rejected
  expect(afterWrite).toHaveBeenCalledExactlyOnceWith('pty-prompt')
  expect(writes).toHaveLength(1)
  expect(writes).not.toContain('\r')
})
