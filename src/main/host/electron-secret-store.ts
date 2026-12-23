import { safeStorage } from 'electron'
import type { SecretStore } from '../../shared/secret-store'

const KEYCHAIN_UNAVAILABLE = 'The OS keychain is unavailable, so secrets are stored unencrypted.'

/**
 * Electron-backed SecretStore for the desktop app: a pass-through to
 * `electron.safeStorage`, which seals against the OS keychain.
 */
export class ElectronSecretStore implements SecretStore {
  // A changed macOS signature can make even a diagnostic probe wait for user consent.
  private readonly firstCheck =
    process.platform === 'darwin' ? Promise.withResolvers<string | null>() : undefined
  readonly protectionGapOnUse = this.firstCheck?.promise

  isEncryptionAvailable(): boolean {
    const available = safeStorage.isEncryptionAvailable()
    this.firstCheck?.resolve(available ? null : KEYCHAIN_UNAVAILABLE)
    return available
  }

  encryptString(plainText: string): Buffer {
    return safeStorage.encryptString(plainText)
  }

  decryptString(cipher: Buffer): string {
    return safeStorage.decryptString(cipher)
  }

  describeProtectionGap(): string | null {
    if (!safeStorage.isEncryptionAvailable()) {
      // Why platform-specific: the fix differs, and "encryption unavailable" alone
      // sends users looking in the wrong place.
      return process.platform === 'linux'
        ? 'The OS keyring is unavailable, so secrets are stored unencrypted. Install and unlock gnome-keyring or kwallet to seal them.'
        : KEYCHAIN_UNAVAILABLE
    }
    // Why this is not folded into isEncryptionAvailable(): on Linux with no keyring,
    // Electron falls back to `basic_text`, which "encrypts" with a hardcoded password.
    // It round-trips, so sealing and unsealing genuinely work and must keep working —
    // reporting it unavailable would strand every credential already stored this way.
    // But it protects nothing, and reporting it as sealed is the actual lie.
    return describeLinuxBackendGap()
  }
}

// Electron omits getSelectedStorageBackend at runtime outside Linux despite its type declaration.
function describeLinuxBackendGap(): string | null {
  if (process.platform !== 'linux') {
    return null
  }
  const probe = (safeStorage as Partial<typeof safeStorage>).getSelectedStorageBackend
  if (typeof probe !== 'function') {
    return null
  }
  let backend: string
  try {
    backend = probe.call(safeStorage)
  } catch {
    return null
  }
  return backend === 'basic_text'
    ? 'Secrets are obfuscated with a built-in key, not protected by the OS keyring. Install and unlock gnome-keyring or kwallet, then restart DevCrew, to seal them properly.'
    : null
}
