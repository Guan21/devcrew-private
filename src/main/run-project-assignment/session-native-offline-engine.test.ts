import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { verifySessionNativeOfflineEngine } from './session-native-offline-engine'
import { readWindowsNetstatPorts } from '../../relay/windows-port-scan'
import {
  readWindowsProcessIdentityTableFresh,
  readWindowsProcessImageSnapshot
} from '../windows/windows-process-table'

vi.mock('../../relay/windows-port-scan', () => ({ readWindowsNetstatPorts: vi.fn() }))
vi.mock('../windows/windows-process-table', () => ({
  readWindowsProcessIdentityTableFresh: vi.fn(),
  readWindowsProcessImageSnapshot: vi.fn()
}))
const image = {
  status: 'available' as const,
  pid: 123,
  creationTimeMs: 12,
  imagePath: 'C:/qa/ollama.exe'
}
const model = 'a'.repeat(64)
const options = {
  current: () => true,
  path: image.imagePath,
  pid: 123,
  creationTimeMs: 12,
  version: 'fixture',
  modelSha256: model
}
beforeEach(() => {
  vi.mocked(readWindowsProcessIdentityTableFresh).mockResolvedValue([
    { pid: 123, ppid: 1, name: 'ollama.exe', creationTimeMs: 12 }
  ])
  vi.mocked(readWindowsProcessImageSnapshot).mockResolvedValue(image)
  vi.mocked(readWindowsNetstatPorts).mockResolvedValue([
    { port: 11434, host: '127.0.0.1', pid: 123 }
  ])
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        url.endsWith('/api/version')
          ? { version: 'fixture' }
          : { models: [{ name: 'qwen3:0.6b-q4_K_M', digest: model }] }
    }))
  )
})
afterEach(() => {
  vi.resetAllMocks()
  vi.unstubAllGlobals()
})

it('requires exact process creation, image, listener, engine version and installed model digest', async () => {
  expect(await verifySessionNativeOfflineEngine(options)).toBe(true)
  expect(readWindowsNetstatPorts).toHaveBeenCalledTimes(2)
})
it.each(['pid', 'creation', 'image', 'wildcard', 'version', 'model', 'network'])(
  'denies changed %s observations',
  async (kind) => {
    if (kind === 'pid') {
      vi.mocked(readWindowsNetstatPorts).mockResolvedValue([
        { port: 11434, host: '127.0.0.1', pid: 999 }
      ])
    }
    if (kind === 'creation') {
      vi.mocked(readWindowsProcessImageSnapshot).mockResolvedValue({ ...image, creationTimeMs: 13 })
    }
    if (kind === 'image') {
      vi.mocked(readWindowsProcessImageSnapshot).mockResolvedValue({
        ...image,
        imagePath: 'C:/foreign.exe'
      })
    }
    if (kind === 'wildcard') {
      vi.mocked(readWindowsNetstatPorts).mockResolvedValue([
        { port: 11434, host: '0.0.0.0', pid: 123 }
      ])
    }
    if (kind === 'version' || kind === 'model') {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => ({ ok: true, json: async () => ({ version: 'wrong', models: [] }) }))
      )
    }
    expect(
      await verifySessionNativeOfflineEngine({ ...options, current: () => kind !== 'network' })
    ).toBe(false)
  }
)
it('rechecks ownership after HTTP observations and rejects a replacement listener', async () => {
  vi.mocked(readWindowsNetstatPorts)
    .mockResolvedValueOnce([{ port: 11434, host: '127.0.0.1', pid: 123 }])
    .mockResolvedValue([{ port: 11434, host: '127.0.0.1', pid: 999 }])
  expect(await verifySessionNativeOfflineEngine(options)).toBe(false)
})
