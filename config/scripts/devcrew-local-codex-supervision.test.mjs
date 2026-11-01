import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { superviseForeground } from './devcrew-local-codex-bootstrap.mjs'
import {
  executeJournaledTask,
  interruptedTasks,
  taskJournal
} from './devcrew-local-codex-journal.mjs'
import { pollWorker } from './devcrew-local-codex-watch.mjs'
import { parseTrustedTask, selectPendingTasks } from './devcrew-local-codex-worker.mjs'

const roots = []
const workerSha = 'b'.repeat(40)
const task = {
  id: 'supervisor-interrupted-task',
  branch: 'review/source',
  sha: 'a'.repeat(40),
  mode: 'qa',
  goal: 'Inspect immutable source.'
}
afterEach(() => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})
function fixture() {
  const home = mkdtempSync(join(tmpdir(), 'devcrew-supervision-'))
  roots.push(home)
  const state = { runs: 0 }
  return {
    home,
    state,
    params: {
      root: home,
      home,
      options: { workerSha, publish: false, drafts: false },
      command: async (bin, args) =>
        bin === 'git' ? (args[0] === 'rev-parse' ? workerSha : '') : JSON.stringify([[]]),
      parseTask: parseTrustedTask,
      selectTasks: selectPendingTasks,
      runTask: async () => {
        state.runs++
        throw new Error('Interrupted task must not run')
      }
    }
  }
}

describe('bounded foreground Worker supervision', () => {
  it('waits one minute between at most three nonzero-exit retries', async () => {
    const exits = [1, 2, 3, 4]
    const signals = new EventEmitter()
    const verify = vi.fn(async () => {})
    const launch = vi.fn(() => ({ exit: Promise.resolve(exits.shift()), drain: vi.fn() }))
    const wait = vi.fn(async () => {})
    expect(await superviseForeground({ launch, verify, signals, wait })).toBe(4)
    expect(launch).toHaveBeenCalledTimes(4)
    expect(verify).toHaveBeenCalledTimes(4)
    expect(wait.mock.calls.map(([ms]) => ms)).toEqual([60_000, 60_000, 60_000])
    expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM')).toBe(0)
  })

  it('does not retry a normal exit, including a remotely stopped Worker', async () => {
    const launch = vi.fn(() => ({ exit: Promise.resolve(0), drain: vi.fn() }))
    const wait = vi.fn()
    expect(
      await superviseForeground({
        launch,
        verify: async () => {},
        signals: new EventEmitter(),
        wait
      })
    ).toBe(0)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it('uses the real one-minute delay and releases its timer after recovery', async () => {
    vi.useFakeTimers()
    let attempt = 0
    const launch = vi.fn(() => ({
      exit: Promise.resolve(++attempt === 1 ? 1 : 0),
      drain: vi.fn()
    }))
    const running = superviseForeground({
      launch,
      verify: async () => {},
      signals: new EventEmitter()
    })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(launch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(await running).toBe(0)
    expect(launch).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('rebinds drain to the new child after a nonzero-exit restart', async () => {
    const signals = new EventEmitter()
    const oldDrain = vi.fn()
    const newDrain = vi.fn()
    let finish
    const launch = vi
      .fn()
      .mockReturnValueOnce({ exit: Promise.resolve(1), drain: oldDrain })
      .mockImplementationOnce(() => ({
        exit: new Promise((done) => {
          finish = done
        }),
        drain: newDrain
      }))
    const running = superviseForeground({
      launch,
      verify: async () => {},
      signals,
      wait: async () => {}
    })
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2))
    signals.emit('SIGTERM')
    expect(oldDrain).not.toHaveBeenCalled()
    expect(newDrain).toHaveBeenCalledTimes(1)
    finish(0)
    expect(await running).toBe(0)
  })

  it('drains only the current child and never restarts after a supervisor signal', async () => {
    const signals = new EventEmitter()
    let finish
    const drain = vi.fn()
    const launch = vi.fn(() => ({
      exit: new Promise((done) => {
        finish = done
      }),
      drain
    }))
    const wait = vi.fn()
    const running = superviseForeground({ launch, verify: async () => {}, signals, wait })
    await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(1))
    signals.emit('SIGTERM')
    expect(drain).toHaveBeenCalledTimes(1)
    finish(1)
    expect(await running).toBe(1)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
    expect(signals.listenerCount('SIGTERM')).toBe(0)
  })

  it('cancels a pending restart delay on drain without launching another Worker', async () => {
    const signals = new EventEmitter()
    const launch = vi.fn(() => ({ exit: Promise.resolve(1), drain: vi.fn() }))
    const wait = vi.fn(
      (_ms, signal) => new Promise((done) => signal.addEventListener('abort', done, { once: true }))
    )
    const running = superviseForeground({ launch, verify: async () => {}, signals, wait })
    await vi.waitFor(() => expect(wait).toHaveBeenCalledTimes(1))
    signals.emit('SIGINT')
    expect(await running).toBe(0)
    expect(launch).toHaveBeenCalledTimes(1)
    expect(signals.listenerCount('SIGINT')).toBe(0)
  })

  it('revalidates the pinned Worker before retry and refuses drift before a second launch', async () => {
    let checks = 0
    const launch = vi.fn(() => ({ exit: Promise.resolve(1), drain: vi.fn() }))
    await expect(
      superviseForeground({
        launch,
        signals: new EventEmitter(),
        wait: async () => {},
        verify: async () => {
          if (++checks === 2) {
            throw new Error('Worker drift')
          }
        }
      })
    ).rejects.toThrow('Worker drift')
    expect(launch).toHaveBeenCalledTimes(1)
  })

  it('does not turn process recovery into replay of an interrupted task', async () => {
    const f = fixture()
    await expect(
      executeJournaledTask(f.home, task, workerSha, () => {
        throw new Error('crash')
      })
    ).rejects.toThrow('crash')
    const before = readFileSync(taskJournal(f.home, task.id).claim, 'utf8')
    let attempt = 0
    await superviseForeground({
      verify: async () => {},
      signals: new EventEmitter(),
      wait: async () => {},
      launch: () => ({
        drain: vi.fn(),
        exit:
          ++attempt === 1
            ? Promise.resolve(1)
            : pollWorker(f.params).then((result) => {
                expect(result.blocked).toBe(true)
                return 0
              })
      })
    })
    expect(attempt).toBe(2)
    expect(f.state.runs).toBe(0)
    expect(readFileSync(taskJournal(f.home, task.id).claim, 'utf8')).toBe(before)
    expect(interruptedTasks(f.home)).toEqual([task.id])
  })
})
