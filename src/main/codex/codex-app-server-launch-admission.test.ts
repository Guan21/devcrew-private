import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { spawnProcess } from '../../shared/child-process/run-process'
import { openCodexAppServerConnection } from './codex-app-server-connection'

function stub() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    pid: 9_999_999,
    kill: vi.fn()
  })
  const written: Record<string, unknown>[] = []
  child.stdin.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n').filter(Boolean)) {
      written.push(JSON.parse(line))
    }
  })
  child.stdin.on('finish', () => child.emit('exit', 0, null))
  const spawn = vi.fn(() => child) as unknown as typeof spawnProcess
  const answer = () => child.stdout.write(`${JSON.stringify({ id: 1, result: {} })}\n`)
  return { child, spawn, written, answer }
}

describe('Main launch admission on actual App Server writes', () => {
  it('refuses a revoked or aborted launch before spawning', async () => {
    for (const aborted of [true, false]) {
      const f = stub(),
        abort = new AbortController()
      if (aborted) {
        abort.abort()
      }
      f.child.stdin.once('data', f.answer)
      await expect(
        openCodexAppServerConnection(
          {
            command: 'unused',
            args: [],
            admission: {
              signal: abort.signal,
              check: () => {
                if (!aborted) {
                  throw new Error('revoked')
                }
              }
            }
          },
          {},
          f.spawn
        )
      ).rejects.toThrow()
      expect(f.spawn).not.toHaveBeenCalled()
    }
  })

  it('refuses a signal synchronously aborted by its admission callback', async () => {
    const f = stub(),
      abort = new AbortController()
    await expect(
      openCodexAppServerConnection(
        {
          command: 'unused',
          args: [],
          admission: {
            signal: abort.signal,
            check: () => abort.abort()
          }
        },
        {},
        f.spawn
      )
    ).rejects.toThrow()
    expect(f.spawn).not.toHaveBeenCalled()
  })

  it('checks initialize before its actual stdin write', async () => {
    const f = stub(),
      abort = new AbortController()
    let checks = 0
    f.child.stdin.once('data', f.answer)
    await expect(
      openCodexAppServerConnection(
        {
          command: 'unused',
          args: [],
          admission: {
            signal: abort.signal,
            check: () => {
              if (++checks > 1) {
                throw new Error('revoked')
              }
            }
          }
        },
        {},
        f.spawn
      )
    ).rejects.toThrow()
    expect(f.written).toEqual([])
    expect(f.child.stdin.writableEnded).toBe(true)
  })

  it('suppresses initialized after authorization changes during the initialize await', async () => {
    const f = stub(),
      abort = new AbortController()
    let current = true
    const opening = openCodexAppServerConnection(
      {
        command: 'unused',
        args: [],
        admission: {
          signal: abort.signal,
          check: () => {
            if (!current) {
              throw new Error('revoked')
            }
          }
        }
      },
      {},
      f.spawn
    )
    current = false
    f.answer()
    await expect(opening).rejects.toThrow()
    expect(f.written.map((entry) => entry.method)).toEqual(['initialize'])
  })

  it('closes its own child immediately when cancelled during pending initialize', async () => {
    const f = stub(),
      abort = new AbortController()
    const opening = openCodexAppServerConnection(
      {
        command: 'unused',
        args: [],
        admission: {
          signal: abort.signal,
          check: () => {}
        }
      },
      {},
      f.spawn
    )
    abort.abort()
    f.answer()
    await expect(opening).rejects.toThrow()
    expect(f.child.stdin.writableEnded).toBe(true)
    expect(f.written.map((entry) => entry.method)).toEqual(['initialize'])
  })

  it('guards request, notification and response writes after acquisition', async () => {
    const f = stub(),
      abort = new AbortController()
    let current = true
    const opening = openCodexAppServerConnection(
      {
        command: 'unused',
        args: [],
        admission: {
          signal: abort.signal,
          check: () => {
            if (!current) {
              throw new Error('revoked')
            }
          }
        }
      },
      {},
      f.spawn
    )
    f.answer()
    const connection = await opening
    current = false
    await expect(connection.request('turn/start')).rejects.toThrow()
    connection.notify('thread/unsubscribe')
    connection.respond(3, {})
    expect(f.written.map((entry) => entry.method)).toEqual(['initialize', 'initialized'])
    expect(await connection.close()).toBe(true)
  })
  it('rechecks admission after serialization before the actual stdin write', async () => {
    const f = stub(),
      abort = new AbortController()
    const opening = openCodexAppServerConnection(
      {
        command: 'unused',
        args: [],
        admission: {
          signal: abort.signal,
          check: () => {}
        }
      },
      {},
      f.spawn
    )
    f.answer()
    const connection = await opening
    await expect(
      connection.request('turn/start', {
        get threadId() {
          abort.abort()
          return 'thread'
        }
      })
    ).rejects.toThrow()
    expect(f.written.map((entry) => entry.method)).toEqual(['initialize', 'initialized'])
    expect(await connection.close()).toBe(true)
  })
})
