import { createHash, KeyObject, randomBytes, verify } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

type Principal = Readonly<{ actorId: string; clientId: string }>
type Registration = {
  id: string
  fingerprint: string
  version: string
  key: KeyObject
  lifetime: AbortController
}

const challengeLifetimeMs = 5_000

function validId(id: string): boolean {
  return typeof id === 'string' && !!id.trim() && id.isWellFormed() && !id.includes('\0')
}

function deviceId({ actorId, clientId }: Principal): string {
  if (!validId(actorId) || !validId(clientId)) {
    throw new Error('Expected an actor and device identity')
  }
  return JSON.stringify([actorId, clientId])
}

// Main registers public keys independently of the project's current membership grants.
export function createTeamDeviceRegistry(db?: DatabaseSync) {
  const database = db ?? new DatabaseSync(':memory:')
  database.exec(`
    CREATE TABLE IF NOT EXISTS team_device_keys (
      fingerprint TEXT PRIMARY KEY,
      principal TEXT NOT NULL,
      version TEXT
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS team_device_active
      ON team_device_keys(principal) WHERE version IS NOT NULL;
  `)
  const matches = database.prepare(`
    SELECT 1 FROM team_device_keys WHERE fingerprint=? AND principal=? AND version=?
  `)
  const retire = database.prepare(
    'UPDATE team_device_keys SET version=NULL WHERE principal=? AND version IS NOT NULL'
  )
  const revoke = database.prepare(
    'UPDATE team_device_keys SET version=NULL WHERE principal=? AND version=?'
  )
  // Retired fingerprints stay bound to their original owner.
  const enroll = database.prepare(`
    INSERT INTO team_device_keys (fingerprint, principal, version) VALUES (?,?,?)
    ON CONFLICT(fingerprint) DO UPDATE SET version=excluded.version
    WHERE team_device_keys.principal=excluded.principal
  `)
  const registered = new Map<string, Registration>()
  const signals = new WeakMap<AbortSignal, Registration>()
  let closed = false

  function invalidate(entry: Registration) {
    if (registered.get(entry.id) === entry) {
      registered.delete(entry.id)
    }
    signals.delete(entry.lifetime.signal)
    entry.lifetime.abort()
  }

  function isCurrent(signal: AbortSignal): boolean {
    const entry = signals.get(signal)
    if (closed || !entry || signal.aborted) {
      return false
    }
    try {
      if (matches.get(entry.fingerprint, entry.id, entry.version)) {
        return true
      }
    } catch {
      // Loss of access to this generation permanently retires the local proof.
    }
    invalidate(entry)
    return false
  }

  return {
    isCurrent,
    register(principal: Principal, publicKey: KeyObject): () => void {
      const id = deviceId(principal)
      if (
        !(publicKey instanceof KeyObject) ||
        publicKey.type !== 'public' ||
        publicKey.asymmetricKeyType !== 'ed25519'
      ) {
        throw new Error('Expected an Ed25519 public key')
      }
      const fingerprint = createHash('sha256')
        .update(publicKey.export({ format: 'der', type: 'spki' }))
        .digest('hex')
      if (closed) {
        throw new Error('Device registration unavailable')
      }
      const version = randomBytes(32).toString('hex')
      database.exec('BEGIN IMMEDIATE')
      try {
        retire.run(id)
        if (!enroll.run(fingerprint, id, version).changes) {
          throw new Error('Device registration unavailable')
        }
        database.exec('COMMIT')
      } catch (error) {
        database.exec('ROLLBACK')
        throw error
      }
      const previous = registered.get(id)
      const registration = {
        id,
        fingerprint,
        version,
        key: publicKey,
        lifetime: new AbortController()
      }
      registered.set(id, registration)
      signals.set(registration.lifetime.signal, registration)
      if (previous) {
        invalidate(previous)
      }
      return () => {
        if (registered.get(id) === registration) {
          try {
            revoke.run(id, version)
          } finally {
            invalidate(registration)
          }
        }
      }
    },

    async authenticate(
      projectId: string,
      principal: Principal,
      sign: (message: Uint8Array) => Promise<Uint8Array>
    ): Promise<AbortSignal | null> {
      try {
        const { actorId, clientId } = principal
        const id = deviceId({ actorId, clientId })
        const registration = registered.get(id)
        if (closed || !registration || !validId(projectId) || typeof sign !== 'function') {
          return null
        }
        const { signal } = registration.lifetime
        if (!isCurrent(signal)) {
          return null
        }
        const message = Buffer.from(
          JSON.stringify({
            domain: 'devcrew.offline-team.device.v1',
            projectId,
            actorId,
            clientId,
            nonce: randomBytes(32).toString('hex')
          })
        )
        const deadline = performance.now() + challengeLifetimeMs
        const stopped = Promise.withResolvers<null>()
        const stop = () => stopped.resolve(null)
        const timer = setTimeout(stop, challengeLifetimeMs)
        signal.addEventListener('abort', stop, { once: true })
        try {
          // Keep verification bytes private even if the signer edits its input.
          const answer = await Promise.race([sign(Uint8Array.from(message)), stopped.promise])
          if (
            !(answer instanceof Uint8Array) ||
            answer.byteLength !== 64 ||
            !verify(null, message, registration.key, answer) ||
            performance.now() >= deadline ||
            !isCurrent(signal)
          ) {
            return null
          }
          return signal
        } finally {
          clearTimeout(timer)
          signal.removeEventListener('abort', stop)
        }
      } catch {
        return null
      }
    },

    close(): void {
      if (closed) {
        return
      }
      closed = true
      for (const registration of registered.values()) {
        invalidate(registration)
      }
      if (!db) {
        database.close()
      }
    }
  }
}
