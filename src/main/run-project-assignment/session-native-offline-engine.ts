import { resolve } from 'node:path'
import { readWindowsNetstatPorts } from '../../relay/windows-port-scan'
import {
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessImageSnapshot
} from '../windows/windows-process-table'

export async function verifySessionNativeOfflineImage(
  pid: number,
  creationTimeMs: number,
  path: string
): Promise<boolean> {
  const image = await readWindowsProcessImageSnapshot(pid, creationTimeMs)
  return (
    image.status === 'available' &&
    image.pid === pid &&
    image.creationTimeMs === creationTimeMs &&
    resolve(image.imagePath).toLowerCase() === resolve(path).toLowerCase()
  )
}

// These are bounded observations of the local engine, never provider turn identity.
export async function verifySessionNativeOfflineEngine(d: {
  current(): boolean
  path: string
  pid: number
  creationTimeMs: number
  version: string
  modelSha256: string
}): Promise<boolean> {
  const ownsListener = async () => {
    const rows = await readWindowsProcessIdentityTableFresh()
    if (
      !d.current() ||
      !rows.some((row) => row.pid === d.pid && row.creationTimeMs === d.creationTimeMs)
    ) {
      return false
    }
    if (!(await verifySessionNativeOfflineImage(d.pid, d.creationTimeMs, d.path))) {
      return false
    }
    const listeners = (await readWindowsNetstatPorts())?.filter((entry) => entry.port === 11434)
    return (
      d.current() &&
      listeners?.length === 1 &&
      listeners[0].pid === d.pid &&
      listeners[0].host === '127.0.0.1'
    )
  }
  try {
    if (!(await ownsListener())) {
      return false
    }
    const get = async (path: string) => {
      const response = await fetch(`http://127.0.0.1:11434${path}`, {
        redirect: 'error',
        signal: AbortSignal.timeout(3000)
      })
      if (!response.ok || !d.current()) {
        throw new Error('OFFLINE_ENGINE_UNVERIFIABLE')
      }
      return response.json()
    }
    const version = (await get('/api/version')) as { version?: string }
    const tags = (await get('/api/tags')) as { models?: { name?: string; digest?: string }[] }
    return (
      version.version === d.version &&
      tags.models?.some(
        (entry) => entry.name === 'qwen3:0.6b-q4_K_M' && entry.digest === d.modelSha256
      ) === true &&
      (await ownsListener())
    )
  } catch {
    return false
  }
}
