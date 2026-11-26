import { mkdtempSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { NativeLaunchCapabilityGate } from './native-launch-capability'
import type { ProjectResourceAuthorization } from './project-resource-authorization'

describe('Main capability plumbing (authorization source and launch evidence are fixtures)', () => {
  const cleanups: (() => void)[] = []
  afterEach(() =>
    cleanups
      .splice(0)
      .toReversed()
      .forEach((cleanup) => cleanup())
  )
  function fixture() {
    const dir = mkdtempSync(join(tmpdir(), 'native-capability-fixture-'))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    const root = join(dir, 'root')
    mkdirSync(root)
    const canonicalRoot = realpathSync.native(root)
    const stat = statSync(root, { bigint: true })
    let now = 0
    let grant: ProjectResourceAuthorization | null = {
      projectId: 'fixture-project',
      worktreeId: 'fixture-workspace',
      canonicalRoot,
      resourceId: `${stat.dev}:${stat.ino}`,
      realm: 'native',
      hostId: 'local',
      ownershipEpoch: 'fixture-owner-epoch',
      expiresAt: 1000
    }
    const request = {
      projectId: 'fixture-project',
      worktreeId: 'fixture-workspace',
      root,
      cwd: root,
      realm: 'native',
      hostId: 'local'
    }
    const terminal = {
      runtimeId: 'runtime',
      terminalHandle: 'term_fixture',
      ptyId: 'fixture-pty',
      worktreeId: request.worktreeId,
      paneKey: 'fixture-pane',
      processIncarnation: 'fixture-process',
      launchTokenHash: 'fixture-hash',
      hostScope: { kind: 'local' as const, hostId: 'local' as const }
    }
    const gate = new NativeLaunchCapabilityGate(
      'runtime',
      () => grant,
      () => now
    )
    return {
      dir,
      root,
      request,
      terminal,
      gate,
      change: (patch: Partial<ProjectResourceAuthorization>) => {
        grant = { ...grant!, ...patch }
      },
      revoke: () => {
        grant = null
      },
      expire: () => {
        now = 1000
      },
      setTime: (value: number) => {
        now = value
      },
      getGrant: () => grant!,
      setGrant: (value: ProjectResourceAuthorization | null) => {
        grant = value
      }
    }
  }
  it('prepares an opaque capability and consumes it once against the current host binding', () => {
    const f = fixture()
    const token = f.gate.prepare(f.request)
    expect(token).not.toBeNull()
    expect(JSON.stringify(token)).toBe('{}')
    expect(f.gate.consume(token, f.terminal, false)).toBe(true)
    expect(f.gate.fingerprint(f.terminal)).toBeTypeOf('string')
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
    expect(f.gate.fingerprint(f.terminal)).toBeTypeOf('string')
  })
  it('has no producer by default and does not probe arbitrary paths', () => {
    const gate = new NativeLaunchCapabilityGate('runtime', undefined, () => 0)
    expect(
      gate.prepare({
        projectId: 'p',
        worktreeId: 'w',
        root: 'missing',
        cwd: 'missing',
        realm: 'native',
        hostId: 'local'
      })
    ).toBeNull()
  })
  it.each([
    { projectId: 'wrong' },
    { worktreeId: 'wrong' },
    { canonicalRoot: 'wrong' },
    { resourceId: 'wrong' },
    { realm: 'wsl' },
    { hostId: 'foreign' },
    { ownershipEpoch: '' },
    { expiresAt: 0 }
  ])('refuses a mismatching or invalid source lease: %j', (patch) => {
    const f = fixture()
    f.change(patch)
    expect(f.gate.prepare(f.request)).toBeNull()
  })
  it.each([
    { runtimeId: 'wrong' },
    { worktreeId: 'wrong' },
    { processIncarnation: null },
    { launchTokenHash: null },
    { hostScope: { kind: 'wsl', hostId: 'local', distro: 'fixture' } }
  ])('refuses a mismatching native launch: %j', (patch) => {
    const f = fixture()
    const token = f.gate.prepare(f.request)
    expect(f.gate.consume(token, { ...f.terminal, ...patch } as never, false)).toBe(false)
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
  })
  it.each(['epoch', 'expiry', 'revocation', 'resource replacement', 'invalidation'])(
    'fences an asynchronous launch after %s',
    (reason) => {
      const f = fixture()
      const token = f.gate.prepare(f.request)
      if (reason === 'epoch') {
        f.change({ ownershipEpoch: 'new-epoch' })
      }
      if (reason === 'expiry') {
        f.expire()
      }
      if (reason === 'revocation') {
        f.revoke()
      }
      if (reason === 'resource replacement') {
        renameSync(f.root, join(f.dir, 'old'))
        mkdirSync(f.root)
      }
      if (reason === 'invalidation') {
        f.gate.invalidate()
      }
      expect(f.gate.consume(token, f.terminal, false)).toBe(false)
      expect(f.gate.fingerprint(f.terminal)).toBeNull()
    }
  )
  it('rejects forged/copied tokens and adoption of an unbound preexisting process', () => {
    const f = fixture()
    const token = f.gate.prepare(f.request)
    expect(f.gate.consume({}, f.terminal, false)).toBe(false)
    expect(f.gate.consume({ ...token }, f.terminal, false)).toBe(false)
    expect(f.gate.consume(token, f.terminal, true)).toBe(false)
  })
  it.each([{ processIncarnation: 'replacement' }])(
    'retires changed binding %j without restoration',
    (patch) => {
      const f = fixture()
      expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
      expect(f.gate.fingerprint({ ...f.terminal, ...patch })).toBeNull()
      expect(f.gate.fingerprint(f.terminal)).toBeNull()
    }
  )
  it('keeps the current owner after unknown PTY queries and more than 256 replacements', () => {
    const f = fixture()
    expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
    const before = f.gate.fingerprint(f.terminal)
    expect(f.gate.fingerprint({ ...f.terminal, ptyId: 'unknown' })).toBeNull()
    expect(f.gate.fingerprint(f.terminal)).toBe(before)
    let current = f.terminal
    for (let i = 0; i < 258; i++) {
      current = { ...f.terminal, ptyId: `replacement-${i}` }
      expect(f.gate.consume(f.gate.prepare(f.request), current, false)).toBe(true)
    }
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
    expect(f.gate.fingerprint(current)).toBeTypeOf('string')
  })
  it('discards pending launch tokens on failure and limits invalidation to a bound PTY', () => {
    const f = fixture()
    const token = f.gate.prepare(f.request)
    f.gate.discard(token)
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
    expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
    const before = f.gate.fingerprint(f.terminal)
    f.gate.invalidate('other-pty')
    expect(f.gate.fingerprint(f.terminal)).toBe(before)
    f.gate.invalidate(f.terminal.ptyId)
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
  })
  it.each([{}, { paneKey: 'replacement-pane' }, { terminalHandle: 'replacement-handle' }])(
    'retires the prior handle or pane owner on replacement %j',
    (patch) => {
      const f = fixture()
      expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
      const replacement = { ...f.terminal, ...patch, ptyId: 'replacement-pty' }
      expect(f.gate.consume(f.gate.prepare(f.request), replacement, false)).toBe(true)
      expect(f.gate.fingerprint(f.terminal)).toBeNull()
      expect(f.gate.fingerprint(replacement)).toBeTypeOf('string')
    }
  )
  it.each([Number.NaN, Infinity, -Infinity, 60_001])(
    'rejects invalid or excessive expiry %s',
    (expiresAt) => {
      const f = fixture()
      f.change({ expiresAt })
      expect(f.gate.prepare(f.request)).toBeNull()
    }
  )
  it('accepts the bounded deadline without extending it after consumption', () => {
    const f = fixture()
    f.change({ expiresAt: 60_000 })
    const token = f.gate.prepare(f.request)
    f.setTime(59_999)
    expect(f.gate.consume(token, f.terminal, false)).toBe(true)
    f.setTime(60_000)
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
  })
  it('copies mutable source output and retires changed leases permanently', () => {
    const f = fixture()
    const grant = { ...f.getGrant() }
    f.setGrant(grant)
    const token = f.gate.prepare(f.request)
    grant.ownershipEpoch = 'mutated'
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
    grant.ownershipEpoch = 'fixture-owner-epoch'
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
    expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
    f.revoke()
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
    f.setGrant(grant)
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
  })
  it('does not retain source getters as the captured lease', () => {
    const f = fixture()
    let epoch = 'fixture-owner-epoch'
    f.setGrant({
      ...f.getGrant(),
      get ownershipEpoch() {
        return epoch
      }
    })
    const token = f.gate.prepare(f.request)
    epoch = 'replacement'
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
  })
  it('fails closed on source errors at prepare, consume, and binding revalidation', () => {
    const f = fixture()
    let throws = false
    const gate = new NativeLaunchCapabilityGate(
      'runtime',
      () => {
        if (throws) {
          throw new Error('fixture source unavailable')
        }
        return f.getGrant()
      },
      () => 0
    )
    const pending = gate.prepare(f.request)
    throws = true
    expect(gate.prepare(f.request)).toBeNull()
    expect(gate.consume(pending, f.terminal, false)).toBe(false)
    throws = false
    expect(gate.consume(gate.prepare(f.request), f.terminal, false)).toBe(true)
    throws = true
    expect(gate.fingerprint(f.terminal)).toBeNull()
    throws = false
    expect(gate.fingerprint(f.terminal)).toBeNull()
  })
  it('rejects another root or a nested cwd under the minimal exact-root contract', () => {
    const f = fixture()
    const child = join(f.root, 'child')
    mkdirSync(child)
    expect(f.gate.prepare({ ...f.request, root: child })).toBeNull()
    expect(f.gate.prepare({ ...f.request, cwd: child })).toBeNull()
    expect(f.gate.prepare({ ...f.request, cwd: f.dir })).toBeNull()
  })
  it('bounds pending storage and frees discarded capacity', () => {
    const f = fixture()
    const tokens = Array.from({ length: 256 }, () => f.gate.prepare(f.request))
    expect(tokens.every(Boolean)).toBe(true)
    expect(f.gate.prepare(f.request)).toBeNull()
    f.gate.discard(tokens[0])
    expect(f.gate.prepare(f.request)).not.toBeNull()
    f.expire()
    expect(f.gate.consume(tokens[1], f.terminal, false)).toBe(false)
    f.change({ expiresAt: 2000 })
    expect(f.gate.prepare(f.request)).not.toBeNull()
  })
  it('isolates runtime and PTY bindings and fences all pending launches on scoped invalidation', () => {
    const f = fixture()
    const other = {
      ...f.terminal,
      ptyId: 'second-pty',
      terminalHandle: 'second-handle',
      paneKey: 'second-pane'
    }
    expect(f.gate.consume(f.gate.prepare(f.request), f.terminal, false)).toBe(true)
    expect(f.gate.consume(f.gate.prepare(f.request), other, false)).toBe(true)
    const before = f.gate.fingerprint(other)
    const pending = f.gate.prepare(f.request)
    f.gate.invalidate(f.terminal.ptyId)
    expect(f.gate.consume(pending, { ...other, ptyId: 'third' }, false)).toBe(false)
    expect(f.gate.fingerprint(f.terminal)).toBeNull()
    expect(f.gate.fingerprint(other)).toBe(before)
    const foreign = new NativeLaunchCapabilityGate(
      'foreign',
      () => f.getGrant(),
      () => 0
    )
    expect(foreign.consume(f.gate.prepare(f.request), other, false)).toBe(false)
    expect(foreign.consume(foreign.prepare(f.request), other, false)).toBe(false)
  })
  it('subscribes to source invalidation and removes the subscription on disposal', () => {
    const f = fixture()
    let invalidate = () => {}
    let cleaned = false
    const gate = new NativeLaunchCapabilityGate(
      'runtime',
      {
        resolve: () => f.getGrant(),
        subscribe: (callback) => {
          invalidate = callback
          return () => {
            cleaned = true
          }
        }
      },
      () => 0
    )
    expect(gate.consume(gate.prepare(f.request), f.terminal, false)).toBe(true)
    const token = gate.prepare(f.request)
    invalidate()
    expect(gate.consume(token, f.terminal, false)).toBe(false)
    expect(gate.fingerprint(f.terminal)).toBeNull()
    gate.dispose()
    expect(cleaned).toBe(true)
    expect(gate.prepare(f.request)).toBeNull()
  })
  it('fences resolver reentrancy and a backwards or invalid monotonic clock', () => {
    const f = fixture()
    let gate: NativeLaunchCapabilityGate
    gate = new NativeLaunchCapabilityGate(
      'runtime',
      () => {
        gate.invalidate('fixture-pty')
        return f.getGrant()
      },
      () => 0
    )
    expect(gate.prepare(f.request)).toBeNull()
    const token = f.gate.prepare(f.request)
    f.setTime(-1)
    expect(f.gate.consume(token, f.terminal, false)).toBe(false)
    f.setTime(Number.NaN)
    expect(f.gate.prepare(f.request)).toBeNull()
  })
})
