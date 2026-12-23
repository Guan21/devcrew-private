// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useProjectActivity } from './use-project-activity'
const git = vi.hoisted(() => vi.fn())
vi.mock('./project-git-events', () => ({ readProjectGitEvents: git }))
const workspace = { workspaceId: 'W', root: '/A' }
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  git.mockReset()
})

it.each(['armed', 'pending', 'rejected', 'revoked', 'revoked-pending'])(
  'retires both activity timers and pending reads when %s',
  async (phase) => {
    vi.useFakeTimers()
    const late = Promise.withResolvers<never[]>()
    const list = vi.fn()
    const stop = vi.fn()
    let invalidate = () => {}
    for (const read of [git, list]) {
      if (phase.includes('pending')) {
        read.mockReturnValue(late.promise)
      } else if (phase === 'rejected') {
        read.mockRejectedValue(new Error('denied'))
      } else {
        read.mockResolvedValue([])
      }
    }
    vi.stubGlobal('api', {
      sessionNativeExecution: {
        listAttempts: list,
        onInvalidated: (cb: () => void) => {
          invalidate = cb
          return stop
        }
      }
    })
    const { unmount } = renderHook(() => useProjectActivity('A', workspace))
    await act(async () => {})
    expect(list).toHaveBeenCalledTimes(1)
    expect(git).toHaveBeenCalledTimes(1)
    if (phase === 'armed' || phase === 'revoked') {
      expect(vi.getTimerCount()).toBe(2)
    }
    if (phase.startsWith('revoked')) {
      act(invalidate)
      await act(async () => late.resolve([]))
      expect(vi.getTimerCount()).toBe(1)
      await act(async () => {
        await vi.advanceTimersByTimeAsync(61000)
      })
      expect(list).toHaveBeenCalledTimes(1)
      expect(git).toHaveBeenCalledTimes(13)
    }
    unmount()
    const calls = git.mock.calls.length
    await act(async () => late.resolve([]))
    expect(stop).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
    await vi.advanceTimersByTimeAsync(120000)
    expect(list).toHaveBeenCalledTimes(1)
    expect(git).toHaveBeenCalledTimes(calls)
    expect(vi.getTimerCount()).toBe(0)
  }
)

it('does not read or overwrite unavailable if the native subscription is already invalid', async () => {
  vi.useFakeTimers()
  git.mockResolvedValue([])
  const listAttempts = vi.fn().mockResolvedValue([])
  const stop = vi.fn()
  vi.stubGlobal('api', {
    sessionNativeExecution: {
      listAttempts,
      onInvalidated: (invalidate: () => void) => {
        invalidate()
        return stop
      }
    }
  })
  const hook = renderHook(() => useProjectActivity('A', workspace))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31000)
  })
  expect(listAttempts).not.toHaveBeenCalled()
  expect(hook.result.current.attempts).toBe('unavailable')
  hook.unmount()
  expect(stop).toHaveBeenCalledOnce()
  expect(vi.getTimerCount()).toBe(0)
})

it('serializes slow reads and retries only Git after source failures', async () => {
  vi.useFakeTimers()
  const late = Promise.withResolvers<never[]>()
  git.mockReturnValueOnce(late.promise).mockResolvedValue([])
  const listAttempts = vi.fn().mockRejectedValue(new Error('denied'))
  vi.stubGlobal('api', {
    sessionNativeExecution: { listAttempts, onInvalidated: () => () => {} }
  })
  const hook = renderHook(() => useProjectActivity('A', workspace))
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31000)
  })
  expect(git).toHaveBeenCalledOnce()
  expect(hook.result.current.attempts).toBe('error')
  await act(async () => {
    late.reject(new Error('temporary Git read failure'))
  })
  expect(hook.result.current.git).toBe('error')
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000)
  })
  expect(git).toHaveBeenCalledTimes(2)
  expect(hook.result.current.git).toEqual([])
  expect(listAttempts).toHaveBeenCalledOnce()
  hook.unmount()
  expect(vi.getTimerCount()).toBe(0)
})
