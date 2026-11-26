import { mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeLaunchCapabilityGate } from './native-launch-capability'
import { createNativeRunLaunchObserver } from './native-run-launch-observation'
import type { ProjectResourceAuthorizationSource } from './project-resource-authorization'

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups
    .splice(0)
    .toReversed()
    .forEach((cleanup) => cleanup())
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const root = mkdtempSync(join(tmpdir(), 'native-consent-fixture-'))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const stat = statSync(root, { bigint: true })
  let now = 0
  let spent = false
  let grant = {
    projectId: 'p',
    worktreeId: 'w',
    canonicalRoot: realpathSync.native(root),
    resourceId: `${stat.dev}:${stat.ino}`,
    realm: 'native',
    hostId: 'local',
    ownershipEpoch: 'epoch-1',
    expiresAt: 60_000
  }
  const request = {
    projectId: 'p',
    worktreeId: 'w',
    root,
    cwd: root,
    realm: 'native',
    hostId: 'local'
  }
  const intents = new Set<object>()
  let revoke = () => {}
  const source: ProjectResourceAuthorizationSource = {
    resolve: () => grant,
    reserve: (_request, intent) => {
      if (spent) {
        return null
      }
      spent = true
      intents.add(intent)
      return grant
    },
    subscribe: (callback) => {
      revoke = callback
      return () => {}
    }
  }
  const notified = vi.fn()
  const makeGate = () => {
    const gate = new NativeLaunchCapabilityGate('runtime', source, () => now, notified)
    cleanups.push(() => gate.dispose())
    return gate
  }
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
  return {
    source,
    request,
    terminal,
    intents,
    notified,
    makeGate,
    setTime: (value: number) => {
      now = value
    },
    advance: (value: number) => {
      now += value
      vi.advanceTimersByTime(value)
    },
    renew: () => {
      revoke()
      spent = false
      grant = { ...grant, ownershipEpoch: 'epoch-2', expiresAt: now + 60_000 }
    }
  }
}

it('atomically reserves one consent across concurrent launch attempts and gate instances', async () => {
  const f = fixture()
  const first = f.makeGate()
  const second = f.makeGate()
  const tokens = await Promise.all([
    Promise.resolve().then(() => first.prepare(f.request)),
    Promise.resolve().then(() => second.prepare(f.request))
  ])
  expect(tokens.filter(Boolean)).toHaveLength(1)
  expect(f.intents.size).toBe(1)
})

it.each(['discard', 'failure', 'revocation'] as const)(
  'never restores consent after %s',
  (reason) => {
    const f = fixture()
    const gate = f.makeGate()
    const token = gate.prepare(f.request)
    expect(token).not.toBeNull()
    if (reason === 'discard') {
      gate.discard(token)
    }
    if (reason === 'failure') {
      expect(gate.consume(token, f.terminal, true)).toBe(false)
    }
    if (reason === 'revocation') {
      gate.invalidate()
    }
    expect(gate.prepare(f.request)).toBeNull()
    expect(gate.consume(token, f.terminal, false)).toBe(false)
  }
)

it('blocks reentrant prepare before asking the source to spend consent', () => {
  const f = fixture()
  const reserve = f.source.reserve!
  let gate: NativeLaunchCapabilityGate
  let nested: object | null = null
  const source = {
    ...f.source,
    reserve: (...args: Parameters<typeof reserve>) => {
      nested = gate.prepare(f.request)
      return reserve(...args)
    }
  }
  gate = new NativeLaunchCapabilityGate('runtime', source, () => 0)
  cleanups.push(() => gate.dispose())
  expect(gate.prepare(f.request)).not.toBeNull()
  expect(nested).toBeNull()
  expect(f.intents.size).toBe(1)
})

it('fails closed when a reserving source returns no lease instead of falling back to observation', () => {
  const f = fixture()
  const gate = new NativeLaunchCapabilityGate(
    'runtime',
    {
      ...f.source,
      reserve: () => undefined as never
    },
    () => 0
  )
  cleanups.push(() => gate.dispose())
  expect(gate.prepare(f.request)).toBeNull()
})

it('fences a revocation delivered inside the source reservation barrier', () => {
  const f = fixture()
  const reserve = f.source.reserve!
  let gate: NativeLaunchCapabilityGate
  gate = new NativeLaunchCapabilityGate(
    'runtime',
    {
      ...f.source,
      reserve: (...args: Parameters<typeof reserve>) => {
        const lease = reserve(...args)
        gate.invalidate()
        return lease
      }
    },
    () => 0
  )
  cleanups.push(() => gate.dispose())
  expect(gate.prepare(f.request)).toBeNull()
  expect(gate.prepare(f.request)).toBeNull()
  expect(f.intents.size).toBe(1)
})

it('passively expires a binding and notifies without a fingerprint read', () => {
  const f = fixture()
  const gate = f.makeGate()
  expect(gate.consume(gate.prepare(f.request), f.terminal, false)).toBe(true)
  f.advance(59_999)
  expect(f.notified).not.toHaveBeenCalled()
  f.advance(1)
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(gate.fingerprint(f.terminal)).toBeNull()
})

it('expires pending async results and keeps the new epoch beyond the old deadline', () => {
  const f = fixture()
  const gate = f.makeGate()
  const old = gate.prepare(f.request)
  f.advance(30_000)
  f.renew()
  const current = gate.prepare(f.request)
  f.advance(30_000)
  expect(gate.consume(old, f.terminal, false)).toBe(false)
  expect(gate.consume(current, f.terminal, false)).toBe(true)
  expect(f.notified).not.toHaveBeenCalled()
  f.advance(30_000)
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(gate.fingerprint(f.terminal)).toBeNull()
})

it('retires pending consent at its deadline before an async completion', () => {
  const f = fixture()
  const gate = f.makeGate()
  const token = gate.prepare(f.request)
  f.advance(60_000)
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(gate.consume(token, f.terminal, false)).toBe(false)
  expect(gate.prepare(f.request)).toBeNull()
})

it('propagates passive pending expiry through the existing launch observer notification', () => {
  const f = fixture()
  let now = 0
  const observer = createNativeRunLaunchObserver(
    { runtimeId: 'runtime' } as never,
    { ...f.source, resolveLaunchRequest: () => f.request },
    () => true,
    () => now,
    f.notified
  )
  cleanups.push(() => observer.dispose())
  const attempt = observer.capture({ worktreeId: 'w' })
  expect(attempt).not.toBeNull()
  expect(observer.capture({ worktreeId: 'w' })).toBeNull()
  now = 60_000
  vi.advanceTimersByTime(60_000)
  expect(f.notified).toHaveBeenCalledTimes(1)
  expect(attempt!.complete({ ptyId: 'pty', adopted: false, cwd: f.request.cwd })).toBe(false)
})

it('cancels pending expiry notifications on disposal', () => {
  const f = fixture()
  const gate = f.makeGate()
  const token = gate.prepare(f.request)
  gate.dispose()
  f.advance(60_000)
  expect(f.notified).not.toHaveBeenCalled()
  expect(gate.consume(token, f.terminal, false)).toBe(false)
})

it('notifies immediately and fences async completion when the monotonic clock rolls back', () => {
  const f = fixture()
  const gate = f.makeGate()
  const token = gate.prepare(f.request)
  f.setTime(-1)
  expect(gate.consume(token, f.terminal, false)).toBe(false)
  expect(f.notified).toHaveBeenCalledTimes(1)
})

it('does not let an old fingerprint callback remove a new epoch binding for the same PTY', () => {
  const f = fixture()
  let replace = false
  let gate: NativeLaunchCapabilityGate
  const replacement = { ...f.terminal, processIncarnation: 'new-process' }
  gate = new NativeLaunchCapabilityGate(
    'runtime',
    {
      ...f.source,
      resolve: () => {
        if (replace) {
          replace = false
          f.renew()
          expect(gate.consume(gate.prepare(f.request), replacement, false)).toBe(true)
        }
        return f.source.resolve(f.request)
      }
    },
    () => 0
  )
  cleanups.push(() => gate.dispose())
  expect(gate.consume(gate.prepare(f.request), f.terminal, false)).toBe(true)
  replace = true
  expect(gate.fingerprint(f.terminal)).toBeNull()
  expect(gate.fingerprint(replacement)).toBeTypeOf('string')
})
