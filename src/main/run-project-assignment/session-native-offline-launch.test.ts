import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import type * as Os from 'node:os'
import type * as Fs from 'node:fs'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readSessionNativeOfflineLaunch,
  SESSION_NATIVE_OFFLINE_CONFIG
} from './session-native-offline-launch'
import { assignHostProcessToKillOnCloseJob } from '../windows/windows-pty-job'
import { verifySessionNativeOfflineEngine } from './session-native-offline-engine'

const observations = vi.hoisted(() => ({ external: false }))
vi.mock('../windows/windows-pty-job', () => ({ assignHostProcessToKillOnCloseJob: vi.fn() }))
vi.mock('./session-native-offline-engine', () => ({ verifySessionNativeOfflineEngine: vi.fn() }))
vi.mock('node:os', async (original) => ({
  ...(await original<typeof Os>()),
  networkInterfaces: () => ({ loopback: [{ internal: !observations.external }] })
}))
vi.mock('node:fs', async (original) => {
  const actual = await original<typeof Fs>()
  return {
    ...actual,
    lstatSync: (path: string) => {
      if (
        !path.includes('native-offline-') &&
        /(?:[\\/](?:\.codex|AGENTS(?:\.override)?\.md))$/.test(path)
      ) {
        throw Object.assign(new Error('fixture ancestor absent'), { code: 'ENOENT' })
      }
      return actual.lstatSync(path)
    }
  }
})
vi.mock('./session-native-offline-provenance', async () => {
  const { createHash } = await import('node:crypto')
  const hash = (text: string) => createHash('sha256').update(text).digest('hex')
  const config = { digest: `sha256:${hash('model fixture')}`, size: 13 }
  return {
    SESSION_NATIVE_OFFLINE_PROVENANCE: {
      codexSha256: hash('codex fixture'),
      engineSha256: hash('engine fixture'),
      modelManifestSha256: hash(JSON.stringify({ config, layers: [config] }))
    }
  }
})

const directories: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  observations.external = false
  vi.mocked(assignHostProcessToKillOnCloseJob).mockReset()
  vi.mocked(verifySessionNativeOfflineEngine).mockReset()
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})
function profile() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'native-offline-')))
  directories.push(directory)
  return directory
}
function provision() {
  const directory = profile(),
    root = join(directory, 'offline'),
    home = join(root, 'codex-home')
  const digest = (text: string) => createHash('sha256').update(text).digest('hex')
  const put = (path: string, text: string) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
    return { path, sha256: digest(text) }
  }
  const binary = put(join(root, 'codex.exe'), 'codex fixture')
  const engine = {
    ...put(join(root, 'ollama.exe'), 'engine fixture'),
    pid: 321,
    creationTimeMs: 100,
    version: 'fixture'
  }
  const blob = put(
    join(root, 'models', 'blobs', `sha256-${digest('model fixture')}`),
    'model fixture'
  )
  const config = { digest: `sha256:${blob.sha256}`, size: 13 }
  const model = put(
    join(root, 'models', 'manifests', 'registry.ollama.ai', 'library', 'qwen3', '0.6b-q4_K_M'),
    JSON.stringify({ config, layers: [config] })
  )
  put(join(home, 'config.toml'), SESSION_NATIVE_OFFLINE_CONFIG)
  put(
    join(directory, 'session-native-offline.json'),
    JSON.stringify({
      schemaVersion: 1,
      binary,
      engine,
      model: { name: 'qwen3:0.6b-q4_K_M', sha256: model.sha256 }
    })
  )
  return { directory, root, home, binary, engine, blob }
}

describe.skipIf(process.platform !== 'win32' || process.arch !== 'x64')(
  'Windows QA launch assets',
  () => {
    it('admits the explicit no-retry readiness preset and rejects changed retry budgets', () => {
      const qa = provision()
      const ready = `${SESSION_NATIVE_OFFLINE_CONFIG.replace(
        /^request_max_retries = .*\n/gm,
        ''
      ).replace(
        /^stream_max_retries = .*\n/gm,
        ''
      )}request_max_retries = 0\nstream_max_retries = 0\n`
      writeFileSync(join(qa.home, 'config.toml'), ready)
      expect(readSessionNativeOfflineLaunch(qa.directory, qa.directory)).not.toBeNull()
      for (const key of ['request_max_retries', 'stream_max_retries']) {
        writeFileSync(join(qa.home, 'config.toml'), ready.replace(`${key} = 0`, `${key} = 1`))
        expect(readSessionNativeOfflineLaunch(qa.directory, qa.directory)).toBeNull()
      }
    })

    it('refuses a missing manifest before opening a provider connection', () => {
      const directory = profile()
      expect(readSessionNativeOfflineLaunch(directory, directory)).toBeNull()
    })

    it('does not accept declarations of offline isolation or successful preflight as launch proof', () => {
      const directory = profile()
      writeFileSync(
        join(directory, 'session-native-offline.json'),
        JSON.stringify({
          schemaVersion: 1,
          enabled: true,
          offline: true,
          preflightPassed: true,
          command: 'codex.exe',
          model: 'qwen3:0.6b-q4_K_M'
        })
      )
      expect(readSessionNativeOfflineLaunch(directory, directory)).toBeNull()
    })

    it('rejects a manifest-selected home or configuration outside the fixed QA assets', () => {
      const directory = profile()
      mkdirSync(join(directory, 'offline'))
      writeFileSync(
        join(directory, 'session-native-offline.json'),
        JSON.stringify({
          schemaVersion: 1,
          home: '../production',
          config: 'trusted = true',
          binary: { path: '../codex.exe', sha256: 'a'.repeat(64) },
          engine: { path: '../ollama.exe', sha256: 'a'.repeat(64), pid: 1, creationTimeMs: 1 },
          model: { name: 'qwen3:0.6b-q4_K_M', manifest: '../manifest', sha256: 'a'.repeat(64) }
        })
      )
      expect(readSessionNativeOfflineLaunch(directory, directory)).toBeNull()
    })

    it('pins actual asset bytes and revokes admission when the binary is changed', () => {
      const f = provision(),
        launch = readSessionNativeOfflineLaunch(f.directory, f.directory)
      expect(launch).not.toBeNull()
      expect(launch!.current()).toBe(true)
      writeFileSync(f.binary.path, 'changed')
      expect(launch!.current()).toBe(false)
      expect(readSessionNativeOfflineLaunch(f.directory, f.directory)).toBeNull()
    })

    it('refuses preexisting credentials without reading them and rejects later network enablement', () => {
      const f = provision(),
        launch = readSessionNativeOfflineLaunch(f.directory, f.directory)
      expect(launch).not.toBeNull()
      observations.external = true
      expect(launch!.current()).toBe(false)
      expect(readSessionNativeOfflineLaunch(f.directory, f.directory)).toBeNull()
      observations.external = false
      writeFileSync(join(f.home, 'auth.json'), 'must not be read')
      expect(launch!.current()).toBe(false)
      expect(readSessionNativeOfflineLaunch(f.directory, f.directory)).toBeNull()
    })

    it('requires actual initialize home and a live exact connection before trusting a child', async () => {
      const f = provision(),
        launch = readSessionNativeOfflineLaunch(f.directory, f.directory)!
      const base = { pid: 55, closed: false }
      expect(await launch.acceptsConnection(base as never)).toBe(false)
      expect(
        await launch.acceptsConnection({ ...base, initializedCodexHome: 'C:/foreign' } as never)
      ).toBe(false)
      expect(
        await launch.acceptsConnection({
          ...base,
          closed: true,
          initializedCodexHome: f.home
        } as never)
      ).toBe(false)
    })

    it('rejects unapproved provenance even if the manifest agrees with altered binary bytes', () => {
      const f = provision()
      writeFileSync(f.binary.path, 'foreign producer')
      const path = join(f.directory, 'session-native-offline.json')
      const manifest = {
        schemaVersion: 1,
        binary: {
          path: f.binary.path,
          sha256: createHash('sha256').update('foreign producer').digest('hex')
        },
        engine: f.engine,
        model: { name: 'qwen3:0.6b-q4_K_M', sha256: '0'.repeat(64) }
      }
      writeFileSync(path, JSON.stringify(manifest))
      expect(readSessionNativeOfflineLaunch(f.directory, f.directory)).toBeNull()
    })

    it('rejects project configuration introduced in an ancestor after preparation', () => {
      const f = provision(),
        cwd = join(f.directory, 'workspace')
      mkdirSync(cwd)
      const launch = readSessionNativeOfflineLaunch(f.directory, cwd)!
      expect(launch).not.toBeNull()
      mkdirSync(join(f.directory, '.codex'))
      expect(launch.current()).toBe(false)
    })

    it('refuses environment admission when the QA Main cannot own a kill-on-close Job', async () => {
      const f = provision(),
        launch = readSessionNativeOfflineLaunch(f.directory, f.directory)!
      vi.mocked(assignHostProcessToKillOnCloseJob).mockReturnValue(false)
      vi.mocked(verifySessionNativeOfflineEngine).mockResolvedValue(true)
      expect(await launch.verifyEnvironment()).toBe(false)
      expect(verifySessionNativeOfflineEngine).not.toHaveBeenCalled()
    })

    it('requires both Job custody and an actually verified local engine', async () => {
      const f = provision(),
        launch = readSessionNativeOfflineLaunch(f.directory, f.directory)!
      vi.mocked(assignHostProcessToKillOnCloseJob).mockReturnValue(true)
      vi.mocked(verifySessionNativeOfflineEngine).mockResolvedValue(false)
      expect(await launch.verifyEnvironment()).toBe(false)
      vi.mocked(verifySessionNativeOfflineEngine).mockResolvedValue(true)
      expect(await launch.verifyEnvironment()).toBe(true)
    })
  }
)
