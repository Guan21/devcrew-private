import { win32 } from 'node:path'

export type SessionNativeSpawnOrigin = Readonly<{
  ptyId: string
  incarnationId: string
  workspaceId: string
  cwd: string
  pid: number
  nativeWindows: boolean
}>
const listeners = new Set<(origin: SessionNativeSpawnOrigin) => void>()

export type SessionNativeSpawnConfiguration = Readonly<{
  origin: SessionNativeSpawnOrigin
  terminalHandle: string
  shellPath: string
  configuredHome: string | null
  launchSummary: Readonly<{
    launchAgent: string | null
    startupCommandInShellArgs: boolean
  }>
}>
type SpawnConfigurationFields = Omit<SessionNativeSpawnConfiguration, 'origin' | 'terminalHandle'>
const configurationListeners = new Set<{
  terminalHandle: string
  listener: (configuration: SessionNativeSpawnConfiguration) => void
}>()

export function subscribeSessionNativeSpawnConfiguration(
  terminalHandle: string,
  listener: (configuration: SessionNativeSpawnConfiguration) => void
): () => void {
  const subscription = { terminalHandle, listener }
  configurationListeners.add(subscription)
  return () => {
    configurationListeners.delete(subscription)
  }
}

function normalizeConfiguredHome(home: string | null, nativeWindows: boolean): string | null {
  if (
    !nativeWindows ||
    !home ||
    !/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/i.test(home) ||
    /^[\\/]{2}(?:[?.][\\/]|wsl(?:\$|\.localhost)[\\/])/i.test(home)
  ) {
    return null
  }
  return normalizeSessionNativeRoot(home)
}

export function recordSessionNativeSpawnConfiguration(
  origin: SessionNativeSpawnOrigin,
  input: { terminalHandle: string; readConfiguration: () => SpawnConfigurationFields }
): void {
  const matching = [...configurationListeners].filter(
    (subscription) => subscription.terminalHandle === input.terminalHandle
  )
  if (matching.length === 0) {
    return
  }
  try {
    const fields = input.readConfiguration()
    const configuration: SessionNativeSpawnConfiguration = Object.freeze({
      origin: Object.freeze({
        ptyId: origin.ptyId,
        incarnationId: origin.incarnationId,
        workspaceId: origin.workspaceId,
        cwd: origin.cwd,
        pid: origin.pid,
        nativeWindows: origin.nativeWindows
      }),
      terminalHandle: input.terminalHandle,
      shellPath: fields.shellPath,
      configuredHome: normalizeConfiguredHome(fields.configuredHome, origin.nativeWindows),
      launchSummary: Object.freeze({
        launchAgent: fields.launchSummary.launchAgent,
        startupCommandInShellArgs: fields.launchSummary.startupCommandInShellArgs
      })
    })
    for (const { listener } of matching) {
      try {
        listener(configuration)
      } catch {
        /* Optional observation. */
      }
    }
  } catch {
    /* Optional observation. */
  }
}

// Only the winning direct provider spawn calls this; no renderer or wire input.
export function recordSessionNativeSpawnOrigin(origin: SessionNativeSpawnOrigin): void {
  for (const listener of listeners) {
    try {
      listener(Object.freeze({ ...origin }))
    } catch {
      /* Optional observation. */
    }
  }
}
export function subscribeSessionNativeSpawnOrigin(
  listener: (origin: SessionNativeSpawnOrigin) => void
): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
export function normalizeSessionNativeRoot(path: string): string {
  const native = path.startsWith(String.fromCharCode(92, 92, 63, 92)) ? path.slice(4) : path
  return win32
    .resolve(native)
    .replace(/[\\/]+$/, '')
    .toLowerCase()
}
