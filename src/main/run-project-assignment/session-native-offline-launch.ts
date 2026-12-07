import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, readSync, realpathSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import { dirname, isAbsolute, join, parse, relative, resolve } from 'node:path'
import type {
  CodexAppServerConnection,
  CodexAppServerLaunch
} from '../codex/codex-app-server-connection'
import { CODEX_SPAWN_TOKEN_ENV } from '../codex/codex-structured-owner-identity'
import {
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessImageSnapshot
} from '../windows/windows-process-table'
import { verifySessionNativeOfflineEngine } from './session-native-offline-engine'
import { SESSION_NATIVE_OFFLINE_PROVENANCE } from './session-native-offline-provenance'
import { assignHostProcessToKillOnCloseJob } from '../windows/windows-pty-job'

export type SessionNativeOfflineLaunch = {
  launch: CodexAppServerLaunch & { cwd: string }
  current(): boolean
  verifyEnvironment(): Promise<boolean>
  readChildEvidence(): Readonly<{
    pid: number
    creationTimeMs: number
    imagePath: string
    codexHome: string
  }> | null
  acceptsConnection(connection: CodexAppServerConnection): Promise<boolean>
}
export const SESSION_NATIVE_OFFLINE_CONFIG = `model = "qwen3:0.6b-q4_K_M"
model_provider = "qa_offline"
model_context_window = 6144
web_search = "disabled"
approval_policy = "never"
sandbox_mode = "read-only"

[features]
shell_tool = false
view_image = false
sleep_tool = false
multi_agent = false

[model_providers.qa_offline]
name = "QA offline Ollama"
base_url = "http://127.0.0.1:11434/v1"
wire_api = "responses"
requires_openai_auth = false
request_max_retries = 0
stream_max_retries = 0
`
type Asset = { path: string; sha256: string }
type Manifest = {
  schemaVersion: 1
  binary: Asset
  engine: Asset & { pid: number; creationTimeMs: number; version: string }
  model: { name: string; sha256: string }
}
const samePath = (a: string, b: string) => resolve(a).toLowerCase() === resolve(b).toLowerCase()
const hash = (path: string) => {
  const fd = openSync(path, 'r'),
    digest = createHash('sha256'),
    buffer = Buffer.alloc(65_536)
  try {
    let length: number
    while ((length = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      digest.update(buffer.subarray(0, length))
    }
    return digest.digest('hex')
  } finally {
    closeSync(fd)
  }
}
const isolatedNetwork = () => {
  const addresses = Object.values(networkInterfaces()).flatMap((rows) => rows ?? [])
  return addresses.length > 0 && addresses.every((row) => row.internal)
}

// File declarations select QA assets; actual bytes, network and child observations admit them.
export function readSessionNativeOfflineLaunch(
  profile: string,
  cwd: string
): SessionNativeOfflineLaunch | null {
  try {
    if (process.platform !== 'win32' || process.arch !== 'x64' || !isolatedNetwork()) {
      return null
    }
    const root = realpathSync.native(join(profile, 'offline'))
    if (!samePath(root, join(profile, 'offline'))) {
      return null
    }
    const home = join(root, 'codex-home'),
      modelRoot = join(root, 'models')
    const pinned = new Map<string, string>()
    const stamp = (path: string) => {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.isSymbolicLink() || !samePath(realpathSync.native(path), path)) {
        throw new Error('OFFLINE_ASSET_REDIRECTED')
      }
      return JSON.stringify([stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs])
    }
    const pin = (path: string, sha256: string) => {
      if (!/^[a-f0-9]{64}$/.test(sha256)) {
        throw new Error('OFFLINE_HASH_INVALID')
      }
      const before = stamp(path)
      if (hash(path) !== sha256 || stamp(path) !== before) {
        throw new Error('OFFLINE_ASSET_CHANGED')
      }
      pinned.set(path, before)
    }
    const manifestPath = join(profile, 'session-native-offline.json')
    const raw = readFileSync(manifestPath, 'utf8')
    const manifest = JSON.parse(raw) as Manifest
    if (
      manifest.schemaVersion !== 1 ||
      Object.keys(manifest).sort().join() !== 'binary,engine,model,schemaVersion' ||
      manifest.model.name !== 'qwen3:0.6b-q4_K_M'
    ) {
      return null
    }
    if (
      manifest.binary.sha256 !== SESSION_NATIVE_OFFLINE_PROVENANCE.codexSha256 ||
      manifest.engine.sha256 !== SESSION_NATIVE_OFFLINE_PROVENANCE.engineSha256 ||
      manifest.model.sha256 !== SESSION_NATIVE_OFFLINE_PROVENANCE.modelManifestSha256
    ) {
      return null
    }
    if (
      !Number.isSafeInteger(manifest.engine.pid) ||
      manifest.engine.pid < 1 ||
      !Number.isFinite(manifest.engine.creationTimeMs) ||
      manifest.engine.creationTimeMs <= 0 ||
      !manifest.engine.version
    ) {
      return null
    }
    const asset = (entry: Asset) => {
      if (typeof entry.path !== 'string' || !isAbsolute(entry.path)) {
        throw new Error('OFFLINE_PATH_INVALID')
      }
      const path = resolve(entry.path),
        rel = relative(root, path)
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
        throw new Error('OFFLINE_PATH_OUTSIDE_PROFILE')
      }
      pin(path, entry.sha256)
      return path
    }
    const binary = asset(manifest.binary),
      engine = asset(manifest.engine)
    const modelManifest = join(
      modelRoot,
      'manifests',
      'registry.ollama.ai',
      'library',
      'qwen3',
      '0.6b-q4_K_M'
    )
    pin(modelManifest, manifest.model.sha256)
    const model = JSON.parse(readFileSync(modelManifest, 'utf8')) as {
      config: { digest: string; size: number }
      layers: { digest: string; size: number }[]
    }
    if (!model.config || !Array.isArray(model.layers) || model.layers.length > 16) {
      return null
    }
    for (const blob of [model.config, ...model.layers]) {
      if (!/^sha256:[a-f0-9]{64}$/.test(blob.digest)) {
        return null
      }
      const path = join(modelRoot, 'blobs', blob.digest.replace(':', '-'))
      pin(path, blob.digest.slice(7))
      if (lstatSync(path).size !== blob.size) {
        return null
      }
    }
    const config = join(home, 'config.toml')
    if (readFileSync(config, 'utf8') !== SESSION_NATIVE_OFFLINE_CONFIG) {
      return null
    }
    pin(config, createHash('sha256').update(SESSION_NATIVE_OFFLINE_CONFIG).digest('hex'))
    // Credentials are never read; their presence is enough to refuse this QA home.
    const forbidden = [
      join(home, 'auth.json'),
      join(home, 'hooks.json'),
      join(home, 'AGENTS.md'),
      join(home, 'AGENTS.override.md')
    ]
    for (let parent = resolve(cwd); ; parent = dirname(parent)) {
      forbidden.push(
        join(parent, '.codex'),
        join(parent, 'AGENTS.md'),
        join(parent, 'AGENTS.override.md')
      )
      if (parent === parse(parent).root) {
        break
      }
    }
    const absent = () =>
      forbidden.every((path) => {
        try {
          lstatSync(path)
          return false
        } catch (error) {
          return (error as NodeJS.ErrnoException).code === 'ENOENT'
        }
      })
    const current = () => {
      try {
        return (
          isolatedNetwork() &&
          absent() &&
          readFileSync(manifestPath, 'utf8') === raw &&
          [...pinned].every(([path, value]) => stamp(path) === value)
        )
      } catch {
        return false
      }
    }
    if (!current()) {
      return null
    }
    const env = {
      CODEX_HOME: home,
      HOME: home,
      USERPROFILE: home,
      APPDATA: join(home, 'appdata'),
      LOCALAPPDATA: join(home, 'localappdata'),
      TEMP: join(home, 'tmp'),
      TMP: join(home, 'tmp'),
      PATH: `${dirname(binary)};${join(process.env.SystemRoot ?? 'C:/Windows', 'System32')}`,
      ORCA_BACKGROUND_LAUNCH: '1',
      OLLAMA_NO_CLOUD: '1',
      [CODEX_SPAWN_TOKEN_ENV]: randomUUID()
    }
    const allowed =
      /^(systemroot|windir|comspec|pathext|temp|tmp|systemdrive|programdata|programfiles|programfiles\(x86\)|commonprogramfiles)$/i
    const verifyEnvironment = async () => {
      if (!current() || !assignHostProcessToKillOnCloseJob()) {
        return false
      }
      return verifySessionNativeOfflineEngine({
        current,
        path: engine,
        pid: manifest.engine.pid,
        creationTimeMs: manifest.engine.creationTimeMs,
        version: manifest.engine.version,
        modelSha256: manifest.model.sha256
      })
    }
    let childEvidence: ReturnType<SessionNativeOfflineLaunch['readChildEvidence']> = null
    let boundConnection: CodexAppServerConnection | undefined
    return {
      launch: {
        command: binary,
        args: ['app-server'],
        cwd,
        env,
        envToDelete: Object.keys(process.env).filter((key) => !allowed.test(key) && !(key in env))
      },
      current,
      verifyEnvironment,
      readChildEvidence: () =>
        current() && boundConnection && !boundConnection.closed ? childEvidence : null,
      async acceptsConnection(connection) {
        if (
          !current() ||
          connection.closed ||
          !connection.pid ||
          !connection.initializedCodexHome ||
          (boundConnection && boundConnection !== connection) ||
          !samePath(connection.initializedCodexHome, home)
        ) {
          return false
        }
        const rows = await readWindowsProcessIdentityTableFresh()
        const child = rows.find((row) => row.pid === connection.pid && row.ppid === process.pid)
        if (!current() || !child?.creationTimeMs) {
          return false
        }
        const image = await readWindowsProcessImageSnapshot(child.pid, child.creationTimeMs)
        if (
          image.status !== 'available' ||
          image.pid !== child.pid ||
          image.creationTimeMs !== child.creationTimeMs ||
          !samePath(image.imagePath, binary)
        ) {
          return false
        }
        if (!(await verifyEnvironment()) || !current() || connection.closed) {
          return false
        }
        boundConnection = connection
        childEvidence = Object.freeze({
          pid: image.pid,
          creationTimeMs: image.creationTimeMs,
          imagePath: image.imagePath,
          codexHome: connection.initializedCodexHome
        })
        return true
      }
    }
  } catch {
    return null
  }
}
