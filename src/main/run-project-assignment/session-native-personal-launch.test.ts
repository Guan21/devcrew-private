import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readSessionNativePersonalLaunch } from './session-native-personal-launch'
import type { CodexAppServerConnection } from '../codex/codex-app-server-connection'

const directories: string[] = []
afterEach(() =>
  directories.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }))
)

function fixture() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-launch-')))
  directories.push(directory)
  const home = join(directory, 'home')
  mkdirSync(home)
  const command = join(directory, 'codex')
  writeFileSync(command, 'fixture executable')
  let accountId = 'account-a'
  let startTime: number | null = 1000
  const selection = () => ({ profileId: 'local-default', accountId, codexHome: home })
  const readStartTime = vi.fn(async () => startTime)
  const launch = () =>
    readSessionNativePersonalLaunch(directory, {
      selection,
      resolveCommand: () => command,
      readStartTime,
      readProcessTable: async () => ({
        rows: [{ pid: 42, ppid: process.pid, pgid: 42, startedAt: new Date(1000).toISOString() }],
        capturedAtMs: Date.now()
      }),
      platform: 'darwin'
    })
  const connection = (overrides: Partial<CodexAppServerConnection> = {}) =>
    ({
      pid: 42,
      closed: false,
      initializedCodexHome: home,
      request: vi.fn(async () => ({
        config: {
          features: { hooks: false, plugins: false, plugin_hooks: false },
          mcp_servers: {}
        },
        layers: [
          {
            name: { type: 'user', file: join(home, 'config.toml') },
            version: 'fixture',
            config: {}
          }
        ]
      })),
      ...overrides
    }) as CodexAppServerConnection
  return {
    home,
    command,
    selection,
    launch,
    connection,
    readStartTime,
    changeAccount: () => {
      accountId = 'account-b'
    },
    changeStartTime: (value: number | null) => {
      startTime = value
    }
  }
}

describe('Personal Main-owned launch issuer', () => {
  it.each([
    [{ closed: true }, 'CONNECTION_CLOSED'],
    [{ pid: undefined }, 'CONNECTION_PID_UNAVAILABLE'],
    [{ initializedCodexHome: undefined }, 'INITIALIZED_HOME_UNAVAILABLE']
  ] as const)(
    'distinguishes connection rejection gates without granting evidence',
    async (change, reason) => {
      const f = fixture(),
        launch = f.launch()!
      expect(await launch.acceptsConnection(f.connection(change))).toBe(false)
      expect(launch.readAttestationFailure?.()).toBe(reason)
      expect(launch.readChildEvidence()).toBeNull()
    }
  )

  it('distinguishes unavailable start time and changed launch facts', async () => {
    const f = fixture(),
      launch = f.launch()!
    f.changeStartTime(null)
    expect(await launch.acceptsConnection(f.connection())).toBe(false)
    expect(launch.readAttestationFailure?.()).toBe('PROCESS_START_TIME_UNAVAILABLE')
    f.changeAccount()
    expect(await launch.acceptsConnection(f.connection())).toBe(false)
    expect(launch.readAttestationFailure?.()).toBe('LAUNCH_FACTS_CHANGED')
  })

  it.each([
    ['provider secret token=/private/config', 'ATTESTATION_QUERY_FAILED'],
    ['PERSONAL_CONFIG_ISOLATION_UNPROVEN', 'PERSONAL_CONFIG_ISOLATION_UNPROVEN']
  ])('sanitizes configuration rejection %s', async (message, reason) => {
    const f = fixture(),
      launch = f.launch()!
    const request = vi.fn(async () => {
      throw new Error(message)
    })
    expect(await launch.acceptsConnection(f.connection({ request }))).toBe(false)
    expect(launch.readAttestationFailure?.()).toBe(reason)
    expect(launch.readChildEvidence()).toBeNull()
  })

  it('uses the Main selection and bounds the ordinary configured provider to read-only execution', () => {
    const f = fixture()
    const launch = f.launch()!
    expect(launch).not.toBeNull()
    expect(launch.launch.env?.CODEX_HOME).toBe(f.home)
    expect(launch.launch.args).toContain('sandbox_mode="read-only"')
    expect(launch.launch.args).toContain('approval_policy="never"')
    expect(launch.launch.args).toContain('features.hooks=false')
    expect(launch.launch.args).toContain('features.plugins=false')
    expect(launch.launch.args).toContain('notify=[]')
    expect(launch.launch.args.at(-1)).toBe('app-server')
    expect(launch.readChildEvidence()).toBeNull()
  })

  it('binds only one initialized transport and pins its process start time', async () => {
    const f = fixture(),
      launch = f.launch()!,
      connection = f.connection()
    expect(await launch.acceptsConnection(connection)).toBe(true)
    expect(await launch.acceptsConnection(f.connection())).toBe(false)
    expect(launch.readChildEvidence()).toMatchObject({ pid: 42, codexHome: f.home })
    f.changeStartTime(2345)
    expect(await launch.verifyEnvironment()).toBe(false)
    expect(launch.current()).toBe(false)
  })

  it('refuses missing process proof or another initialized home', async () => {
    const f = fixture()
    expect(
      await f.launch()!.acceptsConnection(f.connection({ initializedCodexHome: undefined }))
    ).toBe(false)
    expect(
      await f
        .launch()!
        .acceptsConnection(f.connection({ initializedCodexHome: join(f.home, 'other') }))
    ).toBe(false)
    f.changeStartTime(null)
    expect(await f.launch()!.acceptsConnection(f.connection())).toBe(false)
  })

  it('enumerates configured MCP servers before exposing a thread configuration', async () => {
    const f = fixture(),
      launch = f.launch()!
    const connection = f.connection({
      request: vi.fn(async () => ({
        config: {
          features: { hooks: false, plugins: false, plugin_hooks: false },
          mcp_servers: { 'service.name': {} }
        },
        layers: [
          {
            name: { type: 'user', file: join(f.home, 'config.toml') },
            version: 'fixture',
            config: {}
          }
        ]
      }))
    })
    expect(launch.readThreadConfig?.()).toBeNull()
    expect(await launch.acceptsConnection(connection)).toBe(true)
    expect(launch.readThreadConfig?.()).toMatchObject({
      'mcp_servers."service.name".enabled': false,
      'features.hooks': false,
      'features.plugins': false,
      notify: []
    })
    expect(connection.request).toHaveBeenCalledWith('config/read', {
      cwd: expect.any(String),
      includeLayers: true
    })
  })

  it('refuses uninspectable config sources or missing hook-disable acknowledgement', async () => {
    const f = fixture()
    const request = vi.fn(async () => ({
      config: { features: { hooks: false, plugins: false, plugin_hooks: false } },
      layers: [{ name: { type: 'mdm' }, version: 'fixture', config: {} }]
    }))
    expect(await f.launch()!.acceptsConnection(f.connection({ request }))).toBe(false)
    expect(
      await f
        .launch()!
        .acceptsConnection(
          f.connection({ request: vi.fn(async () => ({ config: {}, layers: [] })) })
        )
    ).toBe(false)
  })

  it('retires permanently when account selection changes or launch artifacts change', () => {
    const f = fixture(),
      launch = f.launch()!
    f.changeAccount()
    expect(launch.current()).toBe(false)
    const fresh = f.launch()!
    writeFileSync(f.command, 'replacement executable')
    expect(fresh.current()).toBe(false)
  })

  it('retires when provider config appears after authorization', () => {
    const f = fixture()
    const launch = f.launch()!
    writeFileSync(join(f.home, 'config.toml'), 'model = "changed"')
    expect(launch.current()).toBe(false)
  })

  it('refuses redirected or unresolved homes and bare command fallbacks', () => {
    const f = fixture()
    expect(readSessionNativePersonalLaunch(f.home, { selection: () => null })).toBeNull()
    expect(
      readSessionNativePersonalLaunch(f.home, {
        selection: f.selection,
        resolveCommand: () => 'codex'
      })
    ).toBeNull()
  })
})
