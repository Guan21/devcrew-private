import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  randomUUID,
  createPublicKey,
  verify,
  generateKeyPairSync
} from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { generateKeyPair, publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { hasLanIdentity, loadLanIdentity, type LanSaved } from './identity'

const roots: string[] = []
const folder = () => {
  const directory = mkdtempSync(join(tmpdir(), 'team-identity-'))
  roots.push(directory)
  return directory
}
afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

function storage() {
  const key = randomBytes(32)
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret' as const,
    encryptString(plain: string) {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), data])
    },
    decryptString(ciphertext: Buffer) {
      const cipher = createDecipheriv('aes-256-gcm', key, ciphertext.subarray(0, 12))
      cipher.setAuthTag(ciphertext.subarray(12, 28))
      return Buffer.concat([cipher.update(ciphertext.subarray(28)), cipher.final()]).toString(
        'utf8'
      )
    }
  }
}
const privateAddress = { address: '192.168.1.10', port: 1024, name: 'テスト・小組' }
const publicKey = () =>
  generateKeyPairSync('ed25519')
    .publicKey.export({ format: 'der', type: 'spki' })
    .toString('base64')
const person = { name: 'Alice', role: 'reviewer' as const, publicKey: publicKey() }
const hosting = { ...privateAddress, teamId: randomUUID(), members: [person] }
const joined = {
  ...privateAddress,
  deviceName: 'desktop',
  teamId: randomUUID(),
  hostKey: publicKeyToBase64(generateKeyPair().publicKey)
}
function file(root: string) {
  const entries = readdirSync(root)
  expect(entries).toHaveLength(1)
  return join(root, entries[0]!)
}

it('preserves a VPN binding across reopening, without relaxing ordinary LAN profiles', () => {
  const root = folder(),
    store = storage()
  const identity = loadLanIdentity(root, store)
  const entry = {
    ...joined,
    address: '100.88.0.8',
    vpnBinding: { address: '100.95.0.11', name: 'Tailscale' }
  }
  identity.save({ joined: entry })
  expect(loadLanIdentity(root, store).saved().joined).toEqual(entry)
  for (const invalid of [
    { ...entry, vpnBinding: undefined },
    { ...entry, address: '1.2.3.4' },
    { ...entry, address: entry.vpnBinding.address },
    { ...entry, vpnBinding: { ...entry.vpnBinding, name: 'Ethernet' } }
  ]) {
    expect(() => identity.save({ joined: invalid })).toThrow()
  }
  expect(() => identity.save({ hosting: { ...hosting, vpnBinding: entry.vpnBinding } })).toThrow()
  expect(loadLanIdentity(root, store).saved().joined).toEqual(entry)
})

it('persists the same signing, box and team identities and isolates returned state', async () => {
  const root = folder(),
    store = storage()
  expect(hasLanIdentity(root)).toBe(false)
  expect(readdirSync(root)).toEqual([])
  const owner = loadLanIdentity(root, store)
  expect(hasLanIdentity(root)).toBe(true)
  const payload = randomBytes(32)
  expect(owner.saved()).toEqual({})
  const pending = { hosting: structuredClone(hosting) }
  owner.save(pending)
  pending.hosting.members.length = 0
  owner.saved().hosting!.members.length = 0
  expect(owner.saved()).toEqual({ hosting })
  const disk = readFileSync(file(root), 'utf8')
  for (const field of [
    owner.teamId,
    owner.publicKey,
    hosting.name,
    person.publicKey,
    hosting.address,
    publicKeyToBase64(owner.hostKeys.secretKey)
  ]) {
    expect(disk).not.toContain(field)
  }
  const restored = loadLanIdentity(root, store)
  expect(restored.teamId).toBe(owner.teamId)
  expect(restored.publicKey).toBe(owner.publicKey)
  expect(restored.hostKeys).toEqual(owner.hostKeys)
  expect(restored.saved()).toEqual({ hosting })
  const key = createPublicKey({
    key: Buffer.from(owner.publicKey, 'base64'),
    type: 'spki',
    format: 'der'
  })
  expect(key.asymmetricKeyType).toBe('ed25519')
  expect(verify(null, payload, key, await restored.sign(payload))).toBe(true)
  restored.save({ joined, paused: true })
  expect(loadLanIdentity(root, store).saved()).toEqual({ joined, paused: true })
  expect(() => owner.save({})).toThrow()
  restored.save({})
  expect(loadLanIdentity(root, store).saved()).toEqual({})
}, 20000)

it('refuses unprotected storage and never stores plaintext', () => {
  const root = folder(),
    store = storage()
  const basic = { ...store, getSelectedStorageBackend: () => 'basic_text' as const }
  expect(() => loadLanIdentity(root, { ...store, isEncryptionAvailable: () => false })).toThrow()
  expect(() => loadLanIdentity(root, basic)).toThrow()
  expect(() =>
    loadLanIdentity(root, {
      ...store,
      encryptString: (plain) => Buffer.from(plain),
      decryptString: (plain) => plain.toString()
    })
  ).toThrow()
  expect(readdirSync(root)).toEqual([])
})

it('does not replace corrupted, unreadable or cross-profile identity files', () => {
  const root = folder(),
    other = folder(),
    store = storage()
  const owner = loadLanIdentity(root, store)
  const path = file(root)
  const original = readFileSync(path)
  expect(() => loadLanIdentity(root, storage())).toThrow()
  expect(readFileSync(path)).toEqual(original)
  const relocated = join(other, readdirSync(root)[0]!)
  writeFileSync(relocated, original)
  expect(() => loadLanIdentity(other, store)).toThrow()
  expect(readFileSync(relocated)).toEqual(original)
  for (const broken of ['{bad', '{}', 'x'.repeat(128 * 1024)]) {
    writeFileSync(path, broken)
    expect(hasLanIdentity(root)).toBe(true)
    expect(() => loadLanIdentity(root, store)).toThrow()
    expect(() => owner.save({ hosting })).toThrow()
    expect(readFileSync(path, 'utf8')).toBe(broken)
  }
})

it('refuses invalid identities, foreign keys, extra fields, duplicate devices and invitations', () => {
  const root = folder(),
    store = storage()
  const identity = loadLanIdentity(root, store),
    original = readFileSync(file(root))
  const hostile: unknown[] = [
    { hosting, joined },
    { invitation: 'not stored' },
    { hosting: { ...hosting, members: [person, person] } },
    { hosting: { ...hosting, teamId: 'bad' } },
    { joined, paused: 1 },
    {
      hosting: {
        ...hosting,
        members: Array.from({ length: 33 }, () => ({ ...person, publicKey: publicKey() }))
      }
    },
    { hosting: { ...hosting, members: [{ ...person, role: 'admin' }] } },
    { hosting: { ...hosting, members: [{ ...person, publicKey: `${person.publicKey}=` }] } },
    { hosting: { ...hosting, members: [{ ...person, publicKey: joined.hostKey }] } },
    { hosting: { ...hosting, members: [{ ...person, secret: 'not stored' }] } },
    { joined: { ...joined, hostKey: Buffer.alloc(32).toString('base64') } },
    { joined: { ...joined, hostKey: joined.hostKey.slice(0, -1) } },
    { joined: { ...joined, teamId: 'some-team' } },
    { joined: { ...joined, invite: 'not stored' } },
    ...['', ' ', '\ud800', 'a\tb', 'a'.repeat(49)].map((deviceName) => ({
      joined: { ...joined, deviceName }
    })),
    ...[
      '127.0.0.1',
      'localhost',
      '8.8.8.8',
      '10.2.3.999',
      '172.32.1.1',
      '169.254.1.2',
      '::1',
      '192.168.1.01'
    ].map((address) => ({ joined: { ...joined, address } })),
    ...[0, 1023, 1024.5, 65536].map((port) => ({ hosting: { ...hosting, port } }))
  ]
  for (const value of hostile) {
    expect(() => identity.save(value as LanSaved)).toThrow()
  }
  expect(identity.saved()).toEqual({})
  expect(readFileSync(file(root))).toEqual(original)
})

it('rejects mismatched public keys on reload and keeps the encrypted source intact', () => {
  const root = folder(),
    store = storage()
  const identity = loadLanIdentity(root, store)
  const boxKey = publicKeyToBase64(identity.hostKeys.publicKey)
  const original = readFileSync(file(root))
  const originalDecrypt = store.decryptString
  for (const [prior, substitute] of [
    [identity.publicKey, publicKey()],
    [boxKey, joined.hostKey]
  ] as const) {
    store.decryptString = (cipher) => originalDecrypt(cipher).replace(prior, substitute)
    expect(() => loadLanIdentity(root, store)).toThrow()
    expect(readFileSync(file(root))).toEqual(original)
  }
})

it('does not publish failed saves or revive cleared approval from leaked object references', () => {
  const root = folder(),
    store = storage()
  const identity = loadLanIdentity(root, store)
  const path = file(root),
    original = readFileSync(path)
  vi.spyOn(store, 'encryptString').mockImplementation(() => {
    throw new Error('sensitive error')
  })
  expect(() => identity.save({ joined })).toThrow(/LAN/)
  expect(identity.saved()).toEqual({})
  expect(readFileSync(path)).toEqual(original)
})

it('retains other pairings on updates and refuses duplicate or oversized archives without replacing saved bytes', () => {
  const root = folder(),
    store = storage()
  const owner = loadLanIdentity(root, store)
  owner.save({ projects: [joined] })
  owner.save({ hosting })
  expect(loadLanIdentity(root, store).saved()).toEqual({ hosting, projects: [joined] })
  const original = readFileSync(file(root))
  expect(() => owner.save({ joined })).toThrow()
  expect(() =>
    owner.save({ projects: Array.from({ length: 5 }, () => ({ ...joined, teamId: randomUUID() })) })
  ).toThrow()
  expect(() =>
    owner.save({ projects: [{ ...joined, hostKey: Buffer.alloc(32).toString('base64') }] })
  ).toThrow()
  expect(readFileSync(file(root))).toEqual(original)
  owner.save({})
  expect(loadLanIdentity(root, store).saved()).toEqual({ projects: [joined] })
  owner.save({ projects: [] })
  expect(loadLanIdentity(root, store).saved()).toEqual({})
})

it('keeps only consented relay routes in protected profiles and binds hosted teams to this device', () => {
  const root = folder(),
    store = storage()
  const identity = loadLanIdentity(root, store)
  const relay = { endpoint: 'https://relay.test', host: identity.publicKey }
  const hosted = { name: hosting.name, teamId: hosting.teamId, members: hosting.members, relay }
  const paired = {
    name: joined.name,
    teamId: joined.teamId,
    hostKey: joined.hostKey,
    deviceName: joined.deviceName,
    relay: { ...relay, host: publicKey() }
  }
  const saved = { hosting: hosted, paused: true, projects: [paired] }
  identity.save(saved)
  expect(loadLanIdentity(root, store).saved()).toEqual(saved)
  expect(readFileSync(file(root), 'utf8')).not.toContain(relay.endpoint)
  for (const invalid of [
    { hosting: { ...hosting, relay } },
    { joined: { ...joined, relay } },
    { hosting: { ...hosted, relay: paired.relay } },
    { projects: [{ ...hosted, relay: paired.relay }] },
    { joined: { ...paired, relay: { ...paired.relay, endpoint: 'https://bad.test?key=secret' } } }
  ]) {
    expect(() => identity.save(invalid as LanSaved)).toThrow()
    expect(loadLanIdentity(root, store).saved()).toEqual(saved)
  }
})
