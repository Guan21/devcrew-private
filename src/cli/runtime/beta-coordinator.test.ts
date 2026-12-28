import { afterEach, expect, it, vi } from 'vitest'
import { supervisionFailure } from '../harness/supervision-failure'
import { RuntimeClient } from './client'
import { readMetadata } from './metadata'
import { sendRequest } from './transport'
import type { RuntimeMetadata } from '../../shared/runtime-bootstrap'

vi.mock('./metadata', () => ({ readMetadata: vi.fn() }))
vi.mock('./transport', () => ({ sendRequest: vi.fn() }))

const version = '1.4.197-beta.6'
const metadata: RuntimeMetadata = {
  runtimeId: 'beta-instance',
  pid: 21,
  startedAt: 100,
  authToken: 'fixture',
  transports: [{ kind: 'named-pipe', endpoint: 'local-endpoint' }]
}
function host(appVersion: string | undefined = version, runtimeId = metadata.runtimeId) {
  vi.mocked(readMetadata).mockImplementation(() => structuredClone(metadata))
  vi.mocked(sendRequest).mockImplementation(async (_, method) => ({
    id: 'request',
    ok: true as const,
    _meta: { runtimeId: metadata.runtimeId },
    result: method === 'status.get' ? { runtimeId, appVersion } : { run: null }
  }))
}
const command = (required: string | null = version) =>
  new RuntimeClient('explicit-profile', 1000, null, null, 'orca', [], required)
const read = (client: RuntimeClient) =>
  client.call('orchestration.runCurrent', { from: 'term_example' })
afterEach(() => vi.resetAllMocks())

it('does not send coordinator commands to another local product', async () => {
  host('1.4.324')
  await expect(read(command())).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
  expect(vi.mocked(sendRequest).mock.calls.map((c) => c[1])).toEqual(['status.get'])
  expect(vi.mocked(sendRequest).mock.calls[0][4]).toBeUndefined()
})
it('refuses missing versions and inconsistent runtime identity', async () => {
  host('')
  await expect(read(command())).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
  host(version, 'other')
  await expect(read(command())).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
  await expect(read(command(null))).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
})
it('uses one probe for concurrent reads in the same explicit profile', async () => {
  host()
  const client = command()
  await Promise.all([read(client), read(client)])
  expect(vi.mocked(sendRequest).mock.calls.map((c) => c[1])).toEqual([
    'status.get',
    'orchestration.runCurrent',
    'orchestration.runCurrent'
  ])
  expect(readMetadata).toHaveBeenCalledWith('explicit-profile')
})
it.each([
  { runtimeId: 'other' },
  { authToken: 'replacement' },
  { pid: 12 },
  { transports: [{ kind: 'named-pipe' as const, endpoint: 'new' }] }
])('rejects a changed local runtime without dispatching', async (patch) => {
  host()
  const client = command()
  await read(client)
  vi.mocked(readMetadata).mockReturnValue({ ...metadata, ...patch })
  await expect(read(client)).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
  expect(sendRequest).toHaveBeenCalledTimes(2)
})
it('leaves unscoped clients unchanged', async () => {
  host('1.4.324')
  await read(new RuntimeClient('regular', 1000, null, null))
  expect(vi.mocked(sendRequest).mock.calls.map((c) => c[1])).toEqual(['orchestration.runCurrent'])
})

it('preserves the routing failure in a paused supervisor report without terminal details', async () => {
  host('1.4.324')
  const error = await read(command()).catch((e: unknown) => e)
  expect(supervisionFailure(error, 'binding')).toEqual({
    reason: 'runtime_unverified',
    gap: 'binding',
    runtimeCode: 'harness_runtime_mismatch'
  })
})

it('does not forward a run creation request after a mismatch', async () => {
  host('1.4.324')
  const client = command()
  await expect(
    client.call('orchestration.runCreate', { from: 'term_example', objective: 'private' })
  ).rejects.toMatchObject({ code: 'harness_runtime_mismatch' })
  expect(vi.mocked(sendRequest).mock.calls.map((c) => c[1])).toEqual(['status.get'])
})
