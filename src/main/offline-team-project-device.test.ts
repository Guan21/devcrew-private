import { createPublicKey, generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, vi } from 'vitest'
import { createTeamDeviceRegistry } from './offline-team-project-device'

const principal = { actorId: 'alice', clientId: 'laptop' }
const projectId = 'project-a'

function device() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return {
    publicKey,
    privateKey,
    sign: async (message: Uint8Array) => sign(null, message, privateKey)
  }
}

async function withRegistries(
  work: (
    first: ReturnType<typeof createTeamDeviceRegistry>,
    second: ReturnType<typeof createTeamDeviceRegistry>
  ) => Promise<void>
) {
  const dir = mkdtempSync(join(tmpdir(), 'team-device-'))
  const file = join(dir, 'registrations.db')
  const a = new DatabaseSync(file)
  const b = new DatabaseSync(file)
  const first = createTeamDeviceRegistry(a)
  const second = createTeamDeviceRegistry(b)
  try {
    await work(first, second)
  } finally {
    first.close()
    second.close()
    a.close()
    b.close()
    rmSync(dir, { recursive: true, force: true })
  }
}

it('fences old device proofs across SQLite connections and keeps stale disposal local', async () => {
  await withRegistries(async (first, second) => {
    const old = device(),
      next = device()
    const dispose = first.register(principal, old.publicKey)
    const signal = (await first.authenticate(projectId, principal, old.sign))!
    expect(first.isCurrent(signal)).toBe(true)
    expect(second.isCurrent(signal)).toBe(false)
    expect(await second.authenticate(projectId, principal, old.sign)).toBeNull()
    const revoke = second.register(principal, next.publicKey)
    expect(first.isCurrent(signal)).toBe(false)
    expect(signal.aborted).toBe(true)
    const late = vi.fn(old.sign)
    expect(await first.authenticate(projectId, principal, late)).toBeNull()
    expect(late).not.toHaveBeenCalled()
    const current = (await second.authenticate(projectId, principal, next.sign))!
    dispose()
    first.close()
    expect(second.isCurrent(current)).toBe(true)
    revoke()
    expect(second.isCurrent(current)).toBe(false)
    expect(current.aborted).toBe(true)
  })
})

it('guards a replacement even when the old registry disposes before its first version check', async () => {
  await withRegistries(async (first, second) => {
    const client = device()
    const oldDisposer = first.register(principal, client.publicKey)
    const old = (await first.authenticate(projectId, principal, client.sign))!
    second.register(principal, client.publicKey)
    oldDisposer()
    expect(old.aborted).toBe(true)
    const current = (await second.authenticate(projectId, principal, client.sign))!
    expect(second.isCurrent(current)).toBe(true)
    first.register(principal, client.publicKey)
    const signer = vi.fn(client.sign)
    expect(await second.authenticate(projectId, principal, signer)).toBeNull()
    expect(signer).not.toHaveBeenCalled()
    expect(current.aborted).toBe(true)
  })
})

it('rejects key reassignment even after retirement and rolls back a conflicting rotation', async () => {
  await withRegistries(async (first, second) => {
    const alice = device(),
      bob = device()
    const other = { actorId: 'bob', clientId: 'tablet' }
    const retire = first.register(principal, alice.publicKey)
    second.register(other, bob.publicKey)
    const signal = (await second.authenticate(projectId, other, bob.sign))!
    expect(() => second.register(other, createPublicKey(alice.privateKey))).toThrow()
    expect(second.isCurrent(signal)).toBe(true)
    retire()
    expect(() => second.register(other, alice.publicKey)).toThrow()
    expect(second.isCurrent(signal)).toBe(true)
  })
})

it('rejects rotation during signing and replay after re-enrolling the identical key', async () => {
  await withRegistries(async (first, second) => {
    const client = device()
    const dispose = first.register(principal, client.publicKey)
    const old = (await first.authenticate(projectId, principal, client.sign))!
    const answer = Promise.withResolvers<Uint8Array>()
    const challenge = Promise.withResolvers<Uint8Array>()
    const pending = first.authenticate(projectId, principal, (bytes) => {
      challenge.resolve(bytes)
      return answer.promise
    })
    const signature = await client.sign(await challenge.promise)
    second.register(principal, client.publicKey)
    answer.resolve(signature)
    expect(await pending).toBeNull()
    expect(first.isCurrent(old)).toBe(false)
    dispose()
    expect(await second.authenticate(projectId, principal, async () => signature)).toBeNull()
    const fresh = (await second.authenticate(projectId, principal, client.sign))!
    expect(second.isCurrent(fresh)).toBe(true)
    first.register(principal, client.publicKey)
    expect(second.isCurrent(fresh)).toBe(false)
    expect(first.isCurrent(old)).toBe(false)
  })
})

it('binds each challenge to the project and device, with fresh nonces and isolated bytes', async () => {
  const registry = createTeamDeviceRegistry()
  const client = device()
  const { authenticate } = registry
  const dispose = registry.register(principal, client.publicKey)
  const messages: Uint8Array[] = []
  const answer = async (message: Uint8Array) => {
    messages.push(message)
    return client.sign(message)
  }
  const first = await authenticate(projectId, principal, answer)
  const second = await authenticate(projectId, principal, answer)
  expect(first?.aborted).toBe(false)
  expect(second?.aborted).toBe(false)
  const challenges = messages.map((bytes) => JSON.parse(new TextDecoder().decode(bytes)))
  expect(challenges[0]).toMatchObject({
    domain: 'devcrew.offline-team.device.v1',
    projectId,
    ...principal,
    nonce: expect.stringMatching(/^[a-f0-9]{64}$/)
  })
  expect(challenges[0].nonce).not.toBe(challenges[1].nonce)
  const replay = () => client.sign(messages[0]!)
  expect(await authenticate(projectId, principal, replay)).toBeNull()
  expect(await authenticate('project-b', principal, replay)).toBeNull()
  expect(
    await authenticate(projectId, principal, (message) => client.sign(message.fill(0)))
  ).toBeNull()
  dispose()
  expect(first?.aborted).toBe(true)
  expect(second?.aborted).toBe(true)
  registry.close()
})

it('refuses malformed, unknown, private, wrong-algorithm or shared identities', async () => {
  const registry = createTeamDeviceRegistry()
  const client = device()
  const other = { ...principal, actorId: 'bob' }
  for (const bad of ['', ' ', '\u0000', '\ud800']) {
    expect(() => registry.register({ ...principal, clientId: bad }, client.publicKey)).toThrow()
  }
  expect(() => registry.register(principal, client.privateKey)).toThrow()
  expect(() => registry.register(principal, generateKeyPairSync('x25519').publicKey)).toThrow()
  registry.register(principal, client.publicKey)
  const copy = createPublicKey(client.privateKey)
  expect(() => registry.register(other, copy)).toThrow()
  expect(() => registry.register({ ...principal, clientId: 'desktop' }, copy)).toThrow()
  const signer = vi.fn(client.sign)
  expect(await registry.authenticate(projectId, other, signer)).toBeNull()
  expect(await registry.authenticate('', principal, signer)).toBeNull()
  expect(signer).not.toHaveBeenCalled()
  for (const invalid of [
    device().sign,
    async () => new Uint8Array(63),
    async () => {
      throw new Error('signing unavailable')
    }
  ]) {
    expect(await registry.authenticate(projectId, principal, invalid)).toBeNull()
  }
  registry.close()
})

it('retires active and unsatisfied proofs on rotation without letting stale disposers revoke successors', async () => {
  const registry = createTeamDeviceRegistry()
  const previous = device()
  const next = device()
  const dispose = registry.register(principal, previous.publicKey)
  const first = await registry.authenticate(projectId, principal, previous.sign)
  const pending = Promise.withResolvers<Uint8Array>()
  const waiting = registry.authenticate(projectId, principal, () => pending.promise)
  const revoke = registry.register(principal, next.publicKey)
  expect(first?.aborted).toBe(true)
  expect(await waiting).toBeNull()
  pending.resolve(new Uint8Array(64))
  dispose()
  expect(await registry.authenticate(projectId, principal, previous.sign)).toBeNull()
  const current = await registry.authenticate(projectId, principal, next.sign)
  expect(current?.aborted).toBe(false)
  expect(
    await registry.authenticate(projectId, principal, (message) => {
      revoke()
      return next.sign(message)
    })
  ).toBeNull()
  expect(current?.aborted).toBe(true)
  expect(await registry.authenticate(projectId, principal, next.sign)).toBeNull()
  registry.close()
})

it('bounds signing time and refuses late valid signatures and closed registrations', async () => {
  vi.useFakeTimers()
  try {
    const registry = createTeamDeviceRegistry()
    const client = device()
    registry.register(principal, client.publicKey)
    const pending = registry.authenticate(projectId, principal, () => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pending).toBeNull()
    const late = registry.authenticate(projectId, principal, (message) => {
      vi.advanceTimersByTime(5_001)
      return client.sign(message)
    })
    expect(await late).toBeNull()
    const current = await registry.authenticate(projectId, principal, client.sign)
    expect(current?.aborted).toBe(false)
    const waiting = registry.authenticate(projectId, principal, () => new Promise(() => {}))
    registry.close()
    registry.close()
    expect(current?.aborted).toBe(true)
    expect(await waiting).toBeNull()
    expect(await registry.authenticate(projectId, principal, client.sign)).toBeNull()
    expect(() => registry.register(principal, client.publicKey)).toThrow()
    expect(vi.getTimerCount()).toBe(0)
  } finally {
    vi.useRealTimers()
  }
})
