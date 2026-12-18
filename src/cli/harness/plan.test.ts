import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { dispatch, type HandlerContext } from '../dispatch'
import { main } from '../index'
import { RuntimeClientError } from '../runtime/types'
import { effectiveAllowedFlags } from '../args'
import { HARNESS_COMMAND_SPECS } from '../specs/harness'

const source = {
  version: 1,
  name: 'Example',
  goal: 'Check payment totals',
  tasks: [
    {
      id: 'review',
      role: 'review',
      agent: 'codex',
      spec: 'Check independently',
      dependsOn: ['test']
    },
    { id: 'test', role: 'test', agent: 'codex', spec: 'Verify output', dependsOn: ['build'] },
    { id: 'build', role: 'implement', agent: 'codex', spec: 'Change totals', dependsOn: [] }
  ]
}
const root = mkdtempSync(join(tmpdir(), 'devcrew-plan-'))
const file = join(root, 'safe.json')
writeFileSync(file, JSON.stringify(source))
const log = vi.spyOn(console, 'log').mockImplementation(() => {})
const initialExitCode = process.exitCode
afterEach(() => {
  log.mockClear()
  vi.unstubAllEnvs()
  process.exitCode = initialExitCode
})
afterAll(() => {
  log.mockRestore()
  rmSync(root, { recursive: true, force: true })
})
function context(flags: Record<string, string>, client?: unknown): HandlerContext {
  return {
    json: true,
    cwd: root,
    flags: new Map(Object.entries(flags)),
    get client() {
      if (!client) {
        throw new Error('unexpected runtime')
      }
      return client as HandlerContext['client']
    }
  }
}
async function plan() {
  await dispatch(['harness', 'plan'], context({ file }))
  return JSON.parse(String(log.mock.calls.at(-1)?.[0])).result
}
it('sorts dependencies without a runtime or implicit remote lookup', async () => {
  vi.stubEnv('ORCA_ENVIRONMENT', 'no-such-environment')
  const first = await plan()
  expect(first.order).toEqual(['build', 'test', 'review'])
  expect(first.manifest).toEqual(source)
  expect(first.digest).toMatch(/^[a-f0-9]{64}$/)
  await main(['harness', 'plan', '--file', file, '--json'], root)
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).result).toEqual(first)
})
it('prints a machine-readable template without launching workers', async () => {
  const ctx = context({ agent: 'codex', goal: 'Build a calculator', acceptance: '2+2=4' })
  await dispatch(['harness', 'create'], {
    cwd: root,
    flags: ctx.flags,
    json: false,
    get client() {
      return ctx.client
    }
  })
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).tasks).toHaveLength(3)
})
it('renders a historical receipt without runtime access or a usable approval', async () => {
  const { digest } = await plan()
  const receipt = join(root, 'receipt.json')
  const result = {
    run: 'run_qa',
    worktree: 'identity:wt2:local:qa',
    maxParallel: 1,
    digest,
    executionDigest: 'a'.repeat(64),
    status: 'paused',
    resumeDigest: 'f'.repeat(64),
    tasks: ['build', 'test', 'review'].map((id, i) => ({
      id,
      taskId: `task_${i}`,
      state: i ? 'queued' : 'succeeded',
      ...(!i ? { dispatchId: 'ctx_0' } : {})
    }))
  }
  writeFileSync(receipt, JSON.stringify({ ok: true, result }))
  await dispatch(['harness', 'report'], context({ file, receipt }))
  const summary = JSON.parse(String(log.mock.calls.at(-1)?.[0])).result
  expect(summary).toMatchObject({ source: 'imported_receipt', phase: 'paused', completed: 1 })
  expect(summary.resumeDigest).toBeUndefined()
  await main(['harness', 'report', '--file', file, '--receipt', receipt], root)
  expect(log.mock.calls.at(-1)?.[0]).toContain('# DevCrew Harness')
  for (const override of [{ run: 'run_other' }, { evidence: 'details' }] as Record<
    string,
    string
  >[]) {
    await expect(
      dispatch(['harness', 'report'], context({ file, receipt, ...override }))
    ).rejects.toThrow()
  }
})
it('creates a bounded draft offline and rejects incomplete or malformed allowances', async () => {
  const flags = {
    agent: 'codex',
    reviewer: 'claude',
    goal: 'Report totals',
    acceptance: 'Check zeros',
    'max-starts': '2',
    'max-minutes': '5',
    'estimate-limit-cents': '60',
    'codex-start-cents': '30',
    'claude-start-cents': '45'
  }
  await dispatch(['harness', 'create'], context(flags))
  const draft = JSON.parse(String(log.mock.calls.at(-1)?.[0])).result
  expect(draft.limits).toEqual({
    maxStarts: 2,
    maxMinutes: 5,
    estimate: { maxUsdCents: 60, usdCentsPerStart: { codex: 30, claude: 45 } }
  })
  const required = { agent: 'codex', goal: 'G', acceptance: 'A' }
  const invalidLimits: Record<string, string>[] = [
    { 'max-minutes': '' },
    { 'max-starts': '2e0' },
    { 'max-starts': '4' },
    { 'estimate-limit-cents': '30' },
    { 'codex-start-cents': '10' }
  ]
  for (const bad of invalidLimits) {
    await expect(
      dispatch(['harness', 'create'], context({ ...required, ...bad }))
    ).rejects.toMatchObject({ code: 'invalid_argument' })
  }
})
it('rejects oversized and non-file inputs without echoing raw data', async () => {
  const large = join(root, 'large.yaml')
  writeFileSync(large, 'private-marker'.repeat(7000))
  for (const path of [large, root, join(root, 'missing.md')]) {
    await expect(dispatch(['harness', 'plan'], context({ file: path }))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
  expect(log).not.toHaveBeenCalled()
})
it('refuses changed plans, implicit callers and remote targeting before runtime access', async () => {
  const { digest } = await plan()
  const valid = { file, run: 'run_test', approve: digest }
  vi.stubEnv('ORCA_TERMINAL_HANDLE', '')
  for (const flags of [
    valid,
    { ...valid, approve: '0'.repeat(64) },
    { ...valid, environment: 'remote' }
  ]) {
    await expect(dispatch(['harness', 'apply'], context(flags))).rejects.toMatchObject({
      code: 'invalid_argument'
    })
  }
})
function runtime(count = 0, run = 'run_test', failSecond = false) {
  let i = 0
  const call = vi.fn(async (name: string, params: Record<string, unknown>) => {
    let result
    if (name === 'orchestration.runCurrent') {
      result = { run: { id: run, legacy: 0 } }
    } else if (name === 'orchestration.taskList') {
      result = { runId: run, legacyReadOnly: false, tasks: [], count }
    } else if (name === 'orchestration.taskCreate') {
      if (failSecond && i === 1) {
        throw new RuntimeClientError('runtime_timeout', 'private-marker', {
          orchestrationRequestId: '5e615f83-a723-4d42-b452-965850813d1a',
          retryCommand: ['orca', 'harness', 'apply', '--file', 'private-marker']
        })
      }
      result = {
        task: { id: `task_${++i}`, run_id: run, status: params.deps ? 'pending' : 'ready' }
      }
    } else {
      throw new Error('unexpected RPC')
    }
    return { id: 'id', ok: true, result, _meta: { runtimeId: 'rt' } }
  })
  return { call }
}
it('does not advertise remote selection, even with ambient environment flags', () => {
  for (const spec of HARNESS_COMMAND_SPECS) {
    expect(effectiveAllowedFlags(spec).sort()).toEqual(
      [...spec.allowedFlags, 'help', 'json'].sort()
    )
  }
})

it('admits only one concurrent writer per local Run', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  const { digest } = await plan()
  const run = 'run_concurrent_test'
  const client = runtime(0, run)
  const apply = () =>
    dispatch(['harness', 'apply'], context({ file, run, approve: digest }, client))
  const attempts = await Promise.allSettled([apply(), apply()])
  expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1)
  expect(
    client.call.mock.calls.filter(([method]) => method === 'orchestration.taskCreate')
  ).toHaveLength(3)
})

it('writes only tasks to an empty bound Run, translating dependency IDs', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  const { digest } = await plan()
  const client = runtime()
  await dispatch(['harness', 'apply'], context({ file, run: 'run_test', approve: digest }, client))
  const writes = client.call.mock.calls.filter(([name]) => name === 'orchestration.taskCreate')
  expect(writes.map(([, p]) => p.deps)).toEqual([undefined, '["task_1"]', '["task_2"]'])
  expect(
    writes.every(([, p]) => p.run === 'run_test' && p.callerTerminalHandle === 'term_qa')
  ).toBe(true)
  expect(JSON.parse(String(log.mock.calls.at(-1)?.[0])).result.workersStarted).toBe(0)
})

it('stops after an uncertain write and never recommends replay of the whole plan', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  const { digest } = await plan()
  const client = runtime(0, 'run_test', true)
  const failure = await dispatch(
    ['harness', 'apply'],
    context({ file, run: 'run_test', approve: digest }, client)
  ).catch((e) => e)
  expect(failure).toMatchObject({
    code: 'harness_staging_incomplete',
    data: {
      created: { build: 'task_1' },
      uncertain: 'test',
      requestId: '5e615f83-a723-4d42-b452-965850813d1a'
    }
  })
  expect(JSON.stringify(failure.data)).not.toContain('private-marker')
  expect(
    client.call.mock.calls.filter(([method]) => method === 'orchestration.taskCreate')
  ).toHaveLength(2)
})
it('does not append to populated or differently bound Runs', async () => {
  vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term_qa')
  const { digest } = await plan()
  for (const client of [runtime(1), runtime(0, 'run_other')]) {
    await expect(
      dispatch(['harness', 'apply'], context({ file, run: 'run_test', approve: digest }, client))
    ).rejects.toThrow()
    expect(client.call.mock.calls.some(([name]) => name === 'orchestration.taskCreate')).toBe(false)
  }
})
