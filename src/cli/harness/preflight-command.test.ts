import { mkdtempSync, realpathSync, writeFileSync, rmSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, beforeEach, it, expect, vi } from 'vitest'
import { dispatch, type HandlerContext } from '../dispatch'
import { reviewDraft } from '../../shared/harness/studio/rehearsal'
import {
  DEMO_PBI,
  studioManifest,
  parsePbi,
  initialCoverage
} from '../../shared/harness/studio/workflow'

const run = 'run_example'
const key = 'wt2:local:example'
let folder: string
beforeEach(() => {
  folder = realpathSync.native(mkdtempSync(join(tmpdir(), 'preflight-')))
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_coordinator')
  vi.stubEnv('ORCA_CLI_CWD', '')
  const coverage = initialCoverage(parsePbi(DEMO_PBI), true)
  coverage[2].plan = 'Check empty state'
  const data = reviewDraft({
    input: DEMO_PBI,
    source: 'demo',
    manifest: studioManifest(),
    layoutKey: 'demo',
    coverage
  })
  writeFileSync(join(folder, 'rehearsal.json'), JSON.stringify({ ...data, changes: [] }))
  writeFileSync(join(folder, 'PBI.md'), DEMO_PBI)
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})
function fixture() {
  let reads = 0
  const state = { remote: false, drift: '' }
  const call = vi.fn(async (method: string) => {
    const late = reads >= 2
    const changed = (field: string) => late && state.drift === field
    const reply: Record<string, unknown> = {
      'orchestration.runCurrent': {
        run: { id: run, consumer_generation: changed('generation') ? 2 : 1, legacy: 0 }
      },
      'worktree.show': {
        worktree: {
          id: 'workspace',
          path: changed('path') ? join(folder, 'other') : folder,
          hostId: 'local',
          isBare: false,
          isMainWorktree: false,
          identity: { key, instanceId: 'example', executionHostId: 'local' }
        }
      },
      'orchestration.gateList': { runId: run, count: changed('gate') ? 1 : 0, gates: [] },
      'orchestration.taskList': {
        runId: run,
        legacyReadOnly: false,
        count: changed('tasks') ? 1 : 0,
        tasks: []
      },
      'orchestration.workerList': {
        page: { total: 0, hasMore: changed('workers'), nextCursor: null },
        workers: []
      }
    }
    if (!(method in reply)) {
      throw new Error('Unexpected runtime mutation')
    }
    if (method === 'orchestration.runCurrent') {
      reads++
    }
    if (changed('file')) {
      writeFileSync(join(folder, 'PBI.md'), 'changed')
    }
    return {
      ok: true,
      result: reply[method],
      _meta: { runtimeId: changed('runtime') ? 'other' : 'local' }
    }
  })
  async function inspect(flags: Record<string, string> = {}) {
    const context = {
      cwd: folder,
      json: true,
      flags: new Map(
        Object.entries({
          run,
          worktree: `identity:${key}`,
          file: 'rehearsal.json',
          'codex-model': 'model-tested',
          ...flags
        })
      ),
      client: { call, isRemote: state.remote } as unknown as HandlerContext['client']
    }
    return dispatch(['harness', 'preflight'], context)
  }
  return { inspect, state, call }
}
it('checks a dedicated empty local run twice and never dispatches', async () => {
  const { inspect, call } = fixture()
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  await inspect()
  const text = String(log.mock.calls[0][0])
  const { result } = JSON.parse(text)
  expect(result).toMatchObject({
    workersStarted: 0,
    executable: false,
    providerEvidence: 'unavailable',
    designApproval: 'pending'
  })
  expect(text).not.toContain(folder)
  expect(text).not.toContain('model-tested')
  expect(call.mock.calls.filter(([method]) => method === 'orchestration.taskList')).toHaveLength(2)
  await inspect({ 'expected-digest': result.bindingDigest })
  await expect(
    inspect({ 'expected-digest': result.bindingDigest, 'codex-model': 'other' })
  ).rejects.toMatchObject({ data: { reason: 'binding_changed' } })
  expect(readdirSync(folder).sort()).toEqual(['PBI.md', 'rehearsal.json'])
})
it.each(['generation', 'path', 'gate', 'tasks', 'workers', 'runtime', 'file'])(
  'fails closed on %s drift',
  async (drift) => {
    const { inspect, state } = fixture()
    state.drift = drift
    await expect(inspect()).rejects.toMatchObject({ code: 'harness_preflight_failed' })
  }
)
it('rejects a remote target, missing identity or invalid prior digest before contacting any host', async () => {
  const { inspect, call, state } = fixture()
  state.remote = true
  await expect(inspect()).rejects.toMatchObject({ code: 'invalid_argument' })
  state.remote = false
  await expect(inspect({ 'expected-digest': 'bad' })).rejects.toMatchObject({
    code: 'invalid_argument'
  })
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  await expect(inspect()).rejects.toMatchObject({ code: 'invalid_argument' })
  expect(call).not.toHaveBeenCalled()
})
