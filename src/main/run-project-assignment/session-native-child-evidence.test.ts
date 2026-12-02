import { afterEach, expect, it, vi } from 'vitest'
import { createSessionNativeChildEvidence } from './session-native-child-evidence'
import { recordSessionNativeSpawnConfiguration } from './session-native-spawn-origin'
import type { SessionNativeOperation } from './session-native-operation-contracts'

const disposers: (() => void)[] = []
afterEach(() => disposers.splice(0).forEach((dispose) => dispose()))

// Injected offline snapshots are not native child/account evidence.
function fixture() {
  let now = 100,
    current = true
  const origin = {
    ptyId: 'pty',
    incarnationId: 'inc',
    workspaceId: 'w',
    cwd: 'E:/root',
    pid: 10,
    nativeWindows: true
  }
  const proof = {
    projectId: 'p',
    workspaceId: 'w',
    canonicalRoot: 'E:/root',
    grantId: 'g',
    ownershipEpoch: 'e',
    sessionId: 's',
    expiresAt: 60100
  }
  const agent = {
    terminalHandle: 'agent',
    processIncarnation: 'pi',
    origin,
    authority: { runtimeId: 'rt', paneKey: 'pane', hostScope: { kind: 'local', hostId: 'local' } }
  }
  const op = {
    reference: 'op',
    sequence: 1,
    document: {},
    proof,
    abort: new AbortController(),
    roles: {
      agent: { terminalHandle: 'agent', paneKey: 'pane' },
      coordinator: { terminalHandle: 'coordinator' }
    },
    capture: { identities: () => ({ agent }), checkCapturedCurrent: () => current },
    state: 'PREPARING'
  } as unknown as SessionNativeOperation
  const rows = [
    { pid: 10, ppid: 1, name: 'pwsh.exe', creationTimeMs: 1000 },
    { pid: 11, ppid: 10, name: 'codex.exe', creationTimeMs: 1001 }
  ]
  const readIdentities = vi.fn(async () => rows)
  const readImage = vi.fn(async (_pid: number, _start: number) => ({
    status: 'available' as const,
    pid: 11,
    creationTimeMs: 1001,
    imagePath: 'E:/codex/codex.exe'
  }))
  const clock = vi.fn(() => now)
  const evidence = createSessionNativeChildEvidence(op, {
    isCurrent: () => current,
    now: clock,
    readIdentities,
    readImage
  })
  disposers.push(evidence.dispose)
  const emit = (changes = {}, handle = 'agent') =>
    recordSessionNativeSpawnConfiguration(
      { ...origin, ...changes },
      {
        terminalHandle: handle,
        readConfiguration: () => ({
          shellPath: 'E:/pwsh.exe',
          configuredHome: 'E:/isolated/home',
          launchSummary: { launchAgent: 'codex', startupCommandInShellArgs: true }
        })
      }
    )
  return {
    evidence,
    op,
    proof,
    origin,
    agent,
    emit,
    rows,
    readIdentities,
    readImage,
    clock,
    expire: () => {
      now = proof.expiresAt
    },
    revoke: () => {
      current = false
    }
  }
}

it('keeps missing facts unverifiable and cannot issue any launch or Submit authority', () => {
  const f = fixture()
  expect(f.evidence.read(f.op)).toMatchObject({
    decision: 'DENY',
    actualChild: 'UNVERIFIABLE',
    adoptedHome: 'UNVERIFIABLE',
    login: 'UNVERIFIABLE',
    prepareRequests: 'UNVERIFIABLE',
    zeroExtraCost: 'UNVERIFIABLE',
    configuration: null,
    processSnapshot: null
  })
  expect(f.readIdentities).not.toHaveBeenCalled()
  expect(f.readImage).not.toHaveBeenCalled()
  expect(f.evidence).not.toHaveProperty('mayStart')
  expect(f.evidence).not.toHaveProperty('childCurrent')
  expect(f.evidence).not.toHaveProperty('allowSubmit')
})

it('records configured home and image snapshot without claiming adoption, ancestry continuity or login', async () => {
  const f = fixture()
  f.emit()
  const result = await f.evidence.refresh(f.op)
  expect(result).toMatchObject({
    decision: 'DENY',
    configuration: { configuredHome: 'e:\\isolated\\home' },
    processSnapshot: { pid: 11, creationTimeMs: 1001, imagePath: 'E:/codex/codex.exe' },
    actualChild: 'UNVERIFIABLE',
    adoptedHome: 'UNVERIFIABLE',
    login: 'UNVERIFIABLE',
    prepareRequests: 'UNVERIFIABLE',
    zeroExtraCost: 'UNVERIFIABLE'
  })
  expect(f.readImage).toHaveBeenCalledWith(11, 1001)
  expect(Object.isFrozen(result)).toBe(true)
})

it.each([
  { workspaceId: 'foreign' },
  { incarnationId: 'old' },
  { pid: 9 },
  { cwd: 'E:/foreign' },
  { nativeWindows: false }
])('rejects foreign configuration origin: %j', async (changes) => {
  const f = fixture()
  f.emit(changes)
  expect((await f.evidence.refresh(f.op)).configuration).toBeNull()
  expect(f.readImage).not.toHaveBeenCalled()
})

it('ignores foreign handle and rejects a foreign operation without consuming this observer', async () => {
  const f = fixture()
  f.emit({}, 'foreign')
  expect(f.evidence.read(f.op).configuration).toBeNull()
  expect((await f.evidence.refresh({ ...f.op })).reason).toBe('OPERATION_MISMATCH')
  f.emit()
  expect((await f.evidence.refresh(f.op)).processSnapshot).not.toBeNull()
})

it.each([
  'sessionId',
  'grantId',
  'ownershipEpoch',
  'projectId',
  'workspaceId',
  'canonicalRoot'
] as const)('retires when the original proof %s is replaced in place', async (field) => {
  const f = fixture()
  f.emit()
  f.proof[field] = 'changed'
  expect((await f.evidence.refresh(f.op)).reason).toBe('BINDING_CHANGED')
  expect(f.readIdentities).not.toHaveBeenCalled()
})

it('retires after document or reserved pane changes', async () => {
  const f = fixture()
  f.emit()
  f.op.roles.agent.paneKey = 'new-pane'
  expect((await f.evidence.refresh(f.op)).reason).toBe('BINDING_CHANGED')
  expect(f.readIdentities).not.toHaveBeenCalled()
})

it('rejects expiry exactly at the original deadline and never reopens', async () => {
  const f = fixture()
  f.emit()
  f.expire()
  expect((await f.evidence.refresh(f.op)).reason).toBe('GRANT_EXPIRED')
  expect(f.readIdentities).not.toHaveBeenCalled()
})

it('abort disposes collection and rejects late native image results', async () => {
  const f = fixture()
  f.emit()
  let complete!: (value: Awaited<ReturnType<typeof f.readImage>>) => void
  f.readImage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      })
  )
  const pending = f.evidence.refresh(f.op)
  await vi.waitFor(() => expect(f.readImage).toHaveBeenCalledTimes(1))
  f.op.abort.abort()
  complete({ status: 'available', pid: 11, creationTimeMs: 1001, imagePath: 'E:/codex/codex.exe' })
  expect(await pending).toMatchObject({
    reason: 'REVOKED',
    configuration: null,
    processSnapshot: null
  })
  f.emit()
  expect(f.evidence.read(f.op).configuration).toBeNull()
})

it('rechecks capture after awaited table read and blocks image collection after revoke', async () => {
  const f = fixture()
  f.emit()
  f.readIdentities.mockImplementationOnce(async () => {
    f.revoke()
    return f.rows
  })
  expect((await f.evidence.refresh(f.op)).reason).toBe('BINDING_CHANGED')
  expect(f.readImage).not.toHaveBeenCalled()
})

it.each(['missing-time', 'ambiguous', 'cycle', 'older-than-parent', 'unavailable'] as const)(
  'does not turn incomplete process observation into a child: %s',
  async (kind) => {
    const f = fixture()
    f.emit()
    if (kind === 'missing-time') {
      delete (f.rows[1] as { creationTimeMs?: number }).creationTimeMs
    }
    if (kind === 'ambiguous') {
      f.rows.push({ ...f.rows[1], pid: 12 })
    }
    if (kind === 'cycle') {
      f.rows[1].ppid = 11
    }
    if (kind === 'older-than-parent') {
      f.rows[1].creationTimeMs = 999
    }
    if (kind === 'unavailable') {
      f.readIdentities.mockRejectedValueOnce(new Error('denied'))
    }
    expect(await f.evidence.refresh(f.op)).toMatchObject({
      decision: 'DENY',
      actualChild: 'UNVERIFIABLE',
      processSnapshot: null
    })
    expect(f.readImage).not.toHaveBeenCalled()
  }
)

it('rejects mismatched image identity and does not retain a previous snapshot on failed refresh', async () => {
  const f = fixture()
  f.emit()
  expect((await f.evidence.refresh(f.op)).processSnapshot).not.toBeNull()
  f.readImage.mockResolvedValueOnce({
    status: 'available',
    pid: 12,
    creationTimeMs: 1001,
    imagePath: 'E:/codex/codex.exe'
  })
  expect((await f.evidence.refresh(f.op)).processSnapshot).toBeNull()
})

it('duplicate configuration cannot replace an original observation', async () => {
  const f = fixture()
  f.emit()
  f.emit()
  expect((await f.evidence.refresh(f.op)).reason).toBe('CONFIGURATION_REPLAY')
  expect(f.readImage).not.toHaveBeenCalled()
})

it('disposal removes collection and a late observation cannot revive it', () => {
  const f = fixture()
  f.evidence.dispose()
  f.emit()
  expect(f.evidence.read(f.op)).toMatchObject({
    reason: 'DISPOSED',
    configuration: null,
    processSnapshot: null
  })
})

it.each(['removed', 'replaced', 'invalidated'] as const)(
  'read retires cached facts when capture is %s independently of the slot',
  async (change) => {
    const f = fixture()
    f.emit()
    expect((await f.evidence.refresh(f.op)).processSnapshot).not.toBeNull()
    if (change === 'removed') {
      f.op.capture = undefined
    }
    if (change === 'replaced') {
      f.op.capture = { ...f.op.capture! }
    }
    if (change === 'invalidated') {
      f.op.capture!.checkCapturedCurrent = () => false
    }
    expect(f.evidence.read(f.op)).toMatchObject({
      reason: 'BINDING_CHANGED',
      configuration: null,
      processSnapshot: null
    })
  }
)

it('read rejects mismatched initial configuration and cannot collect a later replacement', () => {
  const f = fixture()
  f.emit({ pid: 9 })
  expect(f.evidence.read(f.op)).toMatchObject({
    reason: 'CONFIGURATION_MISMATCH',
    configuration: null
  })
  f.emit()
  expect(f.evidence.read(f.op)).toMatchObject({
    reason: 'CONFIGURATION_MISMATCH',
    configuration: null
  })
})

it('read clears snapshots when captured runtime identity changes', async () => {
  const f = fixture()
  f.emit()
  await f.evidence.refresh(f.op)
  f.agent.authority.runtimeId = 'other-runtime'
  expect(f.evidence.read(f.op)).toMatchObject({
    reason: 'BINDING_CHANGED',
    configuration: null,
    processSnapshot: null
  })
})

it.each([60100, 99, Number.NaN])(
  'rejects an invalid final publication clock sample %s',
  async (time) => {
    const f = fixture()
    f.emit()
    f.readImage.mockImplementationOnce(async () => {
      f.clock.mockReturnValueOnce(100).mockReturnValueOnce(100).mockReturnValueOnce(time)
      return { status: 'available', pid: 11, creationTimeMs: 1001, imagePath: 'E:/codex/codex.exe' }
    })
    expect(await f.evidence.refresh(f.op)).toMatchObject({
      reason: time === 60100 ? 'GRANT_EXPIRED' : 'CLOCK_UNVERIFIABLE',
      configuration: null,
      processSnapshot: null
    })
  }
)
