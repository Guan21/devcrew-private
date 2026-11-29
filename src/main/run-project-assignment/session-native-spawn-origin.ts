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
