import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeLaunchCapabilityGate } from './native-launch-capability'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups
    .splice(0)
    .toReversed()
    .forEach((cleanup) => cleanup())
  vi.restoreAllMocks()
  vi.useRealTimers()
})
function fixture(clock: () => number) {
  vi.useFakeTimers()
  const root = mkdtempSync(join(tmpdir(), 'native-clock-failure-'))
  cleanups.push(() => rmSync(root, { force: true, recursive: true }))
  const stat = statSync(root, { bigint: true })
  const request = {
    projectId: 'p',
    worktreeId: 'w',
    root,
    cwd: root,
    realm: 'native',
    hostId: 'local'
  }
  const grant = {
    ...request,
    canonicalRoot: realpathSync.native(root),
    resourceId: `${stat.dev}:${stat.ino}`,
    ownershipEpoch: 'epoch',
    expiresAt: 60_000
  }
  const notified = vi.fn()
  let reserved: object | null = null
  const gate = new NativeLaunchCapabilityGate(
    'runtime',
    {
      resolve: () => grant,
      reserve: (_request, token) => {
        reserved = token
        return grant
      },
      subscribe: () => () => {}
    },
    clock,
    notified
  )
  cleanups.push(() => gate.dispose())
  const terminal = {
    runtimeId: 'runtime',
    terminalHandle: 'handle',
    ptyId: 'pty',
    worktreeId: 'w',
    paneKey: 'pane',
    processIncarnation: 'process',
    launchTokenHash: 'hash',
    hostScope: { kind: 'local' as const, hostId: 'local' as const }
  }
  return { request, grant, notified, gate, terminal, reserved: () => reserved }
}

it('retires and notifies when the scheduling clock throws after pending insertion', () => {
  let reads = 0
  const f = fixture(() => {
    if (++reads === 3) {
      throw new Error('scheduling clock unavailable')
    }
    return 0
  })
  expect(f.gate.prepare(f.request)).toBeNull()
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(f.gate.consume(f.reserved(), f.terminal, false)).toBe(false)
  expect(f.gate.fingerprint(f.terminal)).toBeNull()
})

it('retires and notifies when timer creation throws after pending insertion', () => {
  const f = fixture(() => 0)
  vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce(() => {
    throw new Error('scheduler unavailable')
  })
  expect(f.gate.prepare(f.request)).toBeNull()
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(f.gate.consume(f.reserved(), f.terminal, false)).toBe(false)
})

it('retires on callback clock failure and ignores the stale callback after a new epoch', () => {
  let now = 0
  let throws = false
  const f = fixture(() => {
    if (throws) {
      throw new Error('callback clock unavailable')
    }
    return now
  })
  const schedule = globalThis.setTimeout
  let oldCallback = () => {}
  vi.spyOn(globalThis, 'setTimeout').mockImplementationOnce((callback, delay) => {
    oldCallback = callback as () => void
    return schedule(callback, delay)
  })
  expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
  throws = true
  vi.advanceTimersByTime(60_000)
  expect(f.notified).toHaveBeenCalledTimes(1)
  throws = false
  expect(f.gate.fingerprint(f.terminal)).toBeNull()
  now = 60_000
  f.grant.ownershipEpoch = 'new-epoch'
  f.grant.expiresAt = 120_000
  expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
  const fingerprint = f.gate.fingerprint(f.terminal)
  oldCallback()
  expect(f.gate.fingerprint(f.terminal)).toBe(fingerprint)
  expect(f.notified).toHaveBeenCalledTimes(1)
})
