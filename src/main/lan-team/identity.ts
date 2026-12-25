import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign
} from 'node:crypto'
import { lstatSync, readFileSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { isAbsolute, join } from 'node:path'
import type { safeStorage } from 'electron'
import nacl from 'tweetnacl'
import { MAX_LAN_PROJECTS } from '../../shared/lan-team'
import { z } from 'zod'
import { generateKeyPair, publicKeyFromBase64, publicKeyToBase64 } from '../../shared/e2ee-crypto'
import { classifyRemotePairingHostname } from '../../shared/remote-pairing-address'
import { deviceKey as edKey, relayBinding } from './protocol'
import { vpnBinding, privateVpnAddress, type VpnBinding } from './vpn-binding'
import { bestEffortFsyncDirectorySync, writeDurableSecureJsonFile } from '../../shared/secure-file'

type SafeStorage = typeof safeStorage
type Storage = Pick<SafeStorage, 'isEncryptionAvailable' | 'encryptString' | 'decryptString'>
const filename = 'lan-identity.json'

export function hasLanIdentity(directory: string): boolean {
  return lstatSync(join(directory, filename), { throwIfNoEntry: false }) !== undefined
}

const name = z
  .string()
  .min(1)
  .max(48)
  .refine(
    (value) => !!value.trim() && value.isWellFormed() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  )
function canonical(encoded: string, length: number) {
  const bytes = Buffer.from(encoded, 'base64')
  return bytes.length === length && bytes.toString('base64') === encoded
}
const boxKey = z
  .string()
  .length(44)
  .refine((value) => canonical(value, 32))
const absent = z.never().optional()
const team = { teamId: z.uuid(), name }
const relayed = { ...team, relay: relayBinding, address: absent, port: absent, vpnBinding: absent }
const location = {
  ...team,
  relay: absent,
  address: z.string().refine(isIPv4),
  vpnBinding: vpnBinding.optional(),
  port: z.number().int().min(1024).max(65535)
}
const member = z.strictObject({
  publicKey: edKey,
  name,
  role: z.enum(['member', 'reviewer', 'tech-lead'])
})
const members = z
  .array(member)
  .max(32)
  .refine((rows) => new Set(rows.map((row) => row.publicKey)).size === rows.length)
function validLocation(value: { address: string; vpnBinding?: VpnBinding }) {
  if (!value.vpnBinding) {
    return classifyRemotePairingHostname(value.address) === 'lan'
  }
  return (
    privateVpnAddress(value.address) &&
    ('members' in value
      ? value.vpnBinding.address === value.address
      : value.vpnBinding.address !== value.address)
  )
}
const hosting = z.union([
  z.strictObject({ ...location, members }).refine(validLocation),
  z.strictObject({ ...relayed, members })
])
const peer = { hostKey: boxKey, deviceName: name }
const joined = z.union([
  z.strictObject({ ...location, ...peer }).refine(validLocation),
  z.strictObject({ ...relayed, ...peer })
])
const savedState = z
  .strictObject({
    paused: z.boolean().optional(),
    hosting: hosting.optional(),
    joined: joined.optional(),
    projects: z
      .array(z.union([hosting, joined]))
      .max(MAX_LAN_PROJECTS)
      .optional()
  })
  .refine((value) => !(value.hosting && value.joined))
  .refine((state) => {
    const ids = (state.projects ?? []).map((entry) => entry.teamId)
    const current = state.hosting ?? state.joined
    if (current) {
      ids.push(current.teamId)
    }
    return ids.length <= MAX_LAN_PROJECTS && new Set(ids).size === ids.length
  })
const profile = z.strictObject({
  version: z.literal(1),
  directory: z.string(),
  teamId: z.uuid(),
  hostSecret: boxKey,
  hostPublic: boxKey,
  publicKey: edKey,
  privateKey: z
    .string()
    .length(64)
    .refine((value) => canonical(value, 48)),
  saved: savedState
})

export type LanSaved = z.infer<typeof savedState>
export type LanIdentity = {
  hostKeys: ReturnType<typeof generateKeyPair>
  teamId: string
  publicKey: string
  sign: (bytes: Uint8Array) => Promise<Uint8Array>
  saved: () => LanSaved
  save: (next: LanSaved) => void
}

function requireStorage(storage: Storage) {
  const backend = (storage as Partial<SafeStorage>).getSelectedStorageBackend?.()
  if (
    !storage.isEncryptionAvailable() ||
    backend === 'basic_text' ||
    (process.platform === 'linux' && backend === 'unknown')
  ) {
    throw new Error('LAN identity protection unavailable')
  }
}
function readCiphertext(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) {
    return null
  }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) {
    throw new Error('Invalid LAN identity file')
  }
  return readFileSync(path, 'utf8')
}
function createProfile(directory: string): z.infer<typeof profile> {
  const keys = generateKeyPair()
  const device = generateKeyPairSync('ed25519')
  return {
    version: 1,
    directory,
    teamId: randomUUID(),
    hostSecret: publicKeyToBase64(keys.secretKey),
    hostPublic: publicKeyToBase64(keys.publicKey),
    publicKey: device.publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKey: device.privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'),
    saved: {}
  }
}
function unseal(raw: string, storage: Storage) {
  const record = z
    .strictObject({ version: z.literal(1), ciphertext: z.string().min(1) })
    .parse(JSON.parse(raw))
  const bytes = Buffer.from(record.ciphertext, 'base64')
  if (bytes.toString('base64') !== record.ciphertext) {
    throw new Error('Invalid LAN ciphertext')
  }
  return profile.parse(JSON.parse(storage.decryptString(bytes)))
}

export function loadLanIdentity(directory: string, storage: Storage): LanIdentity {
  try {
    if (
      !isAbsolute(directory) ||
      /^[\\/]{2}/.test(directory) ||
      !lstatSync(directory).isDirectory()
    ) {
      throw new Error('Invalid LAN identity directory')
    }
    requireStorage(storage)
    const root = realpathSync.native(directory)
    const path = join(root, filename)
    let raw = readCiphertext(path)
    const record = raw === null ? createProfile(root) : unseal(raw, storage)
    const deviceKey = createPrivateKey({
      format: 'der',
      type: 'pkcs8',
      key: Buffer.from(record.privateKey, 'base64')
    })
    const keys = nacl.box.keyPair.fromSecretKey(publicKeyFromBase64(record.hostSecret))
    if (
      record.directory !== root ||
      deviceKey.asymmetricKeyType !== 'ed25519' ||
      createPublicKey(deviceKey).export({ type: 'spki', format: 'der' }).toString('base64') !==
        record.publicKey ||
      deviceKey.export({ type: 'pkcs8', format: 'der' }).toString('base64') !== record.privateKey ||
      publicKeyToBase64(keys.publicKey) !== record.hostPublic
    ) {
      throw new Error('LAN identity mismatch')
    }
    function validateHost(state: LanSaved) {
      for (const entry of [state.hosting, state.joined, ...(state.projects ?? [])]) {
        if (entry?.relay && 'members' in entry && entry.relay.host !== record.publicKey) {
          throw new Error('Invalid relay host identity')
        }
        if (
          entry &&
          'hostKey' in entry &&
          !nacl.scalarMult(keys.secretKey, publicKeyFromBase64(entry.hostKey)).some(Boolean)
        ) {
          throw new Error('Invalid LAN host key')
        }
      }
    }
    validateHost(record.saved)
    function save(next: LanSaved) {
      try {
        const saved = savedState.parse(
          next.projects === undefined && record.saved.projects
            ? { ...next, projects: record.saved.projects }
            : next
        )
        if (saved.projects?.length === 0) {
          delete saved.projects
        }
        validateHost(saved)
        requireStorage(storage)
        const plain = JSON.stringify({ ...record, saved })
        const bytes = storage.encryptString(plain)
        if (
          !bytes.length ||
          bytes.equals(Buffer.from(plain)) ||
          storage.decryptString(bytes) !== plain
        ) {
          throw new Error('LAN identity encryption failed')
        }
        const envelope = { version: 1, ciphertext: bytes.toString('base64') }
        if (
          Buffer.byteLength(JSON.stringify(envelope, null, 2)) > 65536 ||
          realpathSync.native(directory) !== root ||
          readCiphertext(path) !== raw
        ) {
          throw new Error('LAN identity changed')
        }
        const staged = join(root, `${randomUUID()}.lan`)
        // The secure writer can report an ACL failure after publishing its output.
        try {
          if (
            !writeDurableSecureJsonFile(staged, envelope) ||
            realpathSync.native(directory) !== root ||
            readCiphertext(path) !== raw
          ) {
            throw new Error('LAN identity update refused')
          }
          renameSync(staged, path)
          bestEffortFsyncDirectorySync(root)
          const published = readCiphertext(path)
          if (published !== JSON.stringify(envelope, null, 2)) {
            throw new Error('LAN identity publication failed')
          }
          raw = published
          record.saved = saved
        } finally {
          rmSync(staged, { force: true })
        }
      } catch {
        throw new Error('LAN identity could not be saved')
      }
    }
    if (raw === null) {
      save({})
    }
    return {
      hostKeys: structuredClone(keys),
      teamId: record.teamId,
      publicKey: record.publicKey,
      sign: async (bytes) => sign(null, bytes, deviceKey),
      saved: () => structuredClone(record.saved),
      save
    }
  } catch {
    throw new Error('LAN identity unavailable')
  }
}

// Switching an encrypted pairing never starts its listener or grants access.
export function switchLanProject(identity: LanIdentity, action: 'park' | 'select', teamId: string) {
  const saved = identity.saved()
  const projects = saved.projects ?? []
  const current = saved.hosting ?? saved.joined
  if (action === 'park') {
    if (!saved.paused || !current || current.teamId !== teamId) {
      return false
    }
    identity.save({ projects: [...projects, current] })
  } else {
    const selected = projects.find((entry) => entry.teamId === teamId)
    if (current || !selected) {
      return false
    }
    identity.save({
      ...('members' in selected ? { hosting: selected } : { joined: selected }),
      paused: true,
      projects: projects.filter((entry) => entry.teamId !== teamId)
    })
  }
  return true
}
