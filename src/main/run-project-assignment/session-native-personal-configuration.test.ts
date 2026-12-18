import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CodexAppServerConnection } from '../codex/codex-app-server-connection'
import { inspectSessionNativePersonalConfiguration } from './session-native-personal-configuration'

const roots: string[] = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))

function fixture() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'personal-config-')))
  roots.push(root)
  const file = join(root, 'config.toml')
  writeFileSync(file, 'model = "fixture"')
  const response = {
    config: {
      features: { hooks: false, plugins: false, plugin_hooks: false },
      mcp_servers: { 'service.name': {} } as Record<string, unknown>
    },
    layers: [{ name: { type: 'user', file }, version: 'fixture-v1', config: {} }]
  }
  const request = vi.fn(async () => response)
  const inspect = () =>
    inspectSessionNativePersonalConfiguration({
      connection: { closed: false, request } as unknown as CodexAppServerConnection,
      cwd: root,
      current: () => true
    })
  return { root, file, response, request, inspect }
}

describe('Personal effective configuration isolation', () => {
  it('disables actual MCP names with quoted TOML keys before thread creation', async () => {
    const f = fixture(),
      configuration = await f.inspect()
    expect(configuration.overrides['mcp_servers."service.name".enabled']).toBe(false)
    expect(Object.isFrozen(configuration.overrides)).toBe(true)
    expect(f.request).toHaveBeenCalledTimes(2)
    expect(await configuration.verify()).toBe(true)
  })

  it('rejects file replacement before late results can remain current', async () => {
    const f = fixture(),
      configuration = await f.inspect()
    writeFileSync(f.file, 'model = "replacement-provider"')
    expect(configuration.current()).toBe(false)
    expect(await configuration.verify()).toBe(false)
  })

  it('detects a newly created ancestor project config', async () => {
    const f = fixture(),
      configuration = await f.inspect()
    mkdirSync(join(f.root, '.codex'))
    writeFileSync(join(f.root, '.codex', 'config.toml'), '[mcp_servers.new]\ncommand = "fixture"')
    expect(configuration.current()).toBe(false)
  })

  it('refuses changed effective config even when observed files are unchanged', async () => {
    const f = fixture(),
      configuration = await f.inspect()
    f.response.config.mcp_servers.new = {}
    expect(await configuration.verify()).toBe(false)
  })

  it.each(['mdm', 'enterpriseManaged', 'unknownSource'])(
    'rejects an unobservable layer %s',
    async (type) => {
      const f = fixture()
      f.response.layers[0]!.name.type = type
      await expect(f.inspect()).rejects.toThrow('PERSONAL_CONFIG_LAYER_UNVERIFIABLE')
    }
  )

  it('rejects config changes between its two initial reads', async () => {
    const f = fixture()
    f.request.mockImplementationOnce(async () => structuredClone(f.response))
    f.request.mockImplementationOnce(async () => {
      f.response.layers[0]!.version = 'replacement-v2'
      return f.response
    })
    await expect(f.inspect()).rejects.toThrow('PERSONAL_CONFIG_RESPONSE_CHANGED')
  })

  it('accepts equivalent object members in a different order during initial inspection', async () => {
    const f = fixture()
    f.request.mockImplementationOnce(async () => structuredClone(f.response))
    f.request.mockImplementationOnce(async () => ({
      layers: f.response.layers,
      config: {
        mcp_servers: f.response.config.mcp_servers,
        features: { plugin_hooks: false, plugins: false, hooks: false }
      }
    }))
    const configuration = await f.inspect()
    expect(configuration.current()).toBe(true)
    expect(configuration.overrides['mcp_servers."service.name".enabled']).toBe(false)
  })

  it('accepts equivalent object members in a different order during later verification', async () => {
    const f = fixture(),
      configuration = await f.inspect()
    f.request.mockImplementationOnce(async () => ({
      layers: structuredClone(f.response.layers),
      config: {
        mcp_servers: structuredClone(f.response.config.mcp_servers),
        features: { plugin_hooks: false, plugins: false, hooks: false }
      }
    }))
    expect(await configuration.verify()).toBe(true)
  })

  it.each(['initial', 'later'])(
    'rejects changed layer precedence during %s checks',
    async (phase) => {
      const f = fixture()
      f.response.layers.push({ ...structuredClone(f.response.layers[0]!), version: 'second-layer' })
      if (phase === 'initial') {
        f.request.mockImplementationOnce(async () => structuredClone(f.response))
        f.request.mockImplementationOnce(async () => {
          f.response.layers.reverse()
          return f.response
        })
        await expect(f.inspect()).rejects.toThrow('PERSONAL_CONFIG_RESPONSE_CHANGED')
      } else {
        const configuration = await f.inspect()
        f.response.layers.reverse()
        expect(await configuration.verify()).toBe(false)
      }
    }
  )

  it('distinguishes file changes even when both response objects remain identical', async () => {
    const f = fixture()
    f.request.mockImplementationOnce(async () => structuredClone(f.response))
    f.request.mockImplementationOnce(async () => {
      writeFileSync(f.file, 'model = "changed-during-read"')
      return f.response
    })
    await expect(f.inspect()).rejects.toThrow('PERSONAL_CONFIG_FILE_CHANGED')
  })
})
