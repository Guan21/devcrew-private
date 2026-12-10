import { lstatSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { CodexAppServerConnection } from '../codex/codex-app-server-connection'

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const observe = (path: string): string => {
  try {
    const entry = lstatSync(path),
      stat = statSync(path)
    if (!stat.isFile()) {
      throw new Error('PERSONAL_CONFIG_NOT_FILE')
    }
    return JSON.stringify([
      realpathSync.native(path),
      entry.dev,
      entry.ino,
      stat.dev,
      stat.ino,
      stat.size,
      stat.mtimeMs,
      stat.ctimeMs
    ])
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return 'absent'
    }
    throw error
  }
}

export const SESSION_NATIVE_PERSONAL_CONFIG_OVERRIDES: Readonly<Record<string, unknown>> =
  Object.freeze({
    'features.hooks': false,
    'features.codex_hooks': false,
    'features.plugins': false,
    'features.plugin_hooks': false,
    'features.apps': false,
    'features.multi_agent': false,
    'features.multi_agent_v2': false,
    'features.shell_tool': false,
    notify: Object.freeze([])
  })

// config/read inspects the effective cwd layers before thread/start constructs its MCP runtime.
export async function inspectSessionNativePersonalConfiguration(d: {
  connection: CodexAppServerConnection
  cwd: string
  current(): boolean
}) {
  const read = async () => {
    if (!d.current() || d.connection.closed) {
      throw new Error('PERSONAL_CONFIG_REVOKED')
    }
    const raw = await d.connection.request('config/read', { cwd: d.cwd, includeLayers: true })
    const serialized = JSON.stringify(raw)
    if (!d.current() || !serialized || Buffer.byteLength(serialized) > 262_144) {
      throw new Error('PERSONAL_CONFIG_UNBOUNDED')
    }
    return { raw, serialized }
  }
  const first = await read()
  const response = record(first.raw),
    config = record(response?.config)
  const features = record(config?.features)
  if (
    !config ||
    !features ||
    features.hooks !== false ||
    features.plugins !== false ||
    features.plugin_hooks !== false ||
    !Array.isArray(response?.layers) ||
    response.layers.length === 0 ||
    response.layers.length > 64
  ) {
    throw new Error('PERSONAL_CONFIG_ISOLATION_UNPROVEN')
  }
  const servers = config.mcp_servers === undefined ? {} : record(config.mcp_servers)
  if (!servers || Object.keys(servers).length > 128) {
    throw new Error('PERSONAL_MCP_CONFIG_INVALID')
  }
  const paths = new Set<string>()
  for (let directory = resolve(d.cwd); ; directory = dirname(directory)) {
    paths.add(join(directory, '.codex', 'config.toml'))
    if (directory === dirname(directory)) {
      break
    }
  }
  for (const value of response.layers) {
    const layer = record(value),
      name = record(layer?.name)
    if (!layer || typeof layer.version !== 'string' || !name) {
      throw new Error('PERSONAL_CONFIG_LAYER_INVALID')
    }
    if (name.type === 'sessionFlags') {
      continue
    }
    const path =
      name.type === 'project' && typeof name.dotCodexFolder === 'string'
        ? join(name.dotCodexFolder, 'config.toml')
        : ['user', 'system', 'packagedDefaults', 'legacyManagedConfigTomlFromFile'].includes(
              String(name.type)
            )
          ? name.file
          : null
    // MDM/cloud layers cannot be observed synchronously when a late result arrives.
    if (typeof path !== 'string' || !isAbsolute(path)) {
      throw new Error('PERSONAL_CONFIG_LAYER_UNVERIFIABLE')
    }
    paths.add(path)
  }
  const observations = new Map([...paths].map((path) => [path, observe(path)]))
  const current = () => {
    try {
      return [...observations].every(([path, value]) => observe(path) === value)
    } catch {
      return false
    }
  }
  const second = await read()
  if (!current()) {
    throw new Error('PERSONAL_CONFIG_FILE_CHANGED')
  }
  if (second.serialized !== first.serialized) {
    const orderOnly = isDeepStrictEqual(JSON.parse(first.serialized), JSON.parse(second.serialized))
    throw new Error(
      orderOnly ? 'PERSONAL_CONFIG_PROPERTY_ORDER_CHANGED' : 'PERSONAL_CONFIG_RESPONSE_CHANGED'
    )
  }
  const overrides: Record<string, unknown> = { ...SESSION_NATIVE_PERSONAL_CONFIG_OVERRIDES }
  for (const name of Object.keys(servers)) {
    if (!name || name.length > 512 || [...name].some((character) => character.charCodeAt(0) < 32)) {
      throw new Error('PERSONAL_MCP_NAME_INVALID')
    }
    overrides[`mcp_servers.${JSON.stringify(name)}.enabled`] = false
  }
  return {
    current,
    overrides: Object.freeze(overrides),
    async verify() {
      if (!current()) {
        return false
      }
      const next = await read()
      return next.serialized === first.serialized && current()
    }
  }
}
