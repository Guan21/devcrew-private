import { expect, it } from 'vitest'
import { parse } from 'yaml'
import {
  checksWorkflow,
  validateChecksConfiguration,
  verifyChecksReceipt
} from './devcrew-local-codex-ci-workflow.mjs'

function fixture() {
  const config = {
    repository: 'Guan21/devcrew-checks-private',
    repositoryId: 123,
    workflowId: 456,
    workflowSha: 'a'.repeat(40)
  }
  const expected = {
    runId: 789,
    requestId: '00000000-0000-4000-8000-000000000000',
    sourceSha: 'b'.repeat(40),
    sourceTree: 'c'.repeat(40),
    snapshotSha: 'd'.repeat(40)
  }
  const run = {
    id: 789,
    workflow_id: 456,
    repository: { id: 123 },
    head_repository: { id: 123 },
    run_attempt: 1,
    event: 'workflow_dispatch',
    path: '.github/workflows/worker-typechecks.yml',
    head_sha: config.workflowSha,
    head_branch: 'main',
    display_title: `worker-${expected.requestId}`,
    status: 'completed',
    conclusion: 'success'
  }
  const job = {
    id: 111,
    run_id: run.id,
    run_attempt: 1,
    head_sha: config.workflowSha,
    head_branch: 'main',
    name: `typecheck (${expected.requestId})`,
    runner_group_name: 'GitHub Actions',
    labels: ['ubuntu-24.04'],
    status: 'completed',
    conclusion: 'success',
    steps: [
      'Validate request',
      'Checkout immutable snapshot',
      'Verify snapshot tree',
      'Node 24',
      'Frozen dependencies',
      'Original Node typecheck',
      'Original Web typecheck'
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' }))
  }
  return { config, expected, run, jobs: { total_count: 1, jobs: [job] } }
}

it('binds a successful receipt to the exact dedicated repository, workflow and request', () => {
  const { config, expected, run, jobs } = fixture()
  expect(verifyChecksReceipt(config, expected, run, jobs)).toMatchObject({
    repository: config.repository,
    runId: 789,
    sourceTree: expected.sourceTree
  })
})

it.each([
  { id: 999 },
  { run_attempt: 2 },
  { repository: { id: 1434522399 } },
  { head_sha: 'e'.repeat(40) },
  { event: 'push' },
  { display_title: 'worker-other' },
  { head_branch: 'source/snapshot' },
  { conclusion: 'failure' }
])('rejects mismatched dispatch evidence %j', (change) => {
  const { config, expected, run, jobs } = fixture()
  expect(() => verifyChecksReceipt(config, expected, { ...run, ...change }, jobs)).toThrow()
})

it('rejects a skipped check even when the job is green', () => {
  const { config, expected, run, jobs } = fixture()
  jobs.jobs[0].steps.at(-1).conclusion = 'skipped'
  expect(() => verifyChecksReceipt(config, expected, run, jobs)).toThrow(/Web/)
})

it('restricts configuration to the reviewed repository and immutable workflow', () => {
  const { config } = fixture()
  expect(validateChecksConfiguration(config)).toBe(config)
  for (const change of [
    { repository: 'other/repo' },
    { workflowSha: 'main' },
    { repositoryId: 0 },
    { workflowId: '456' },
    { command: 'something' }
  ]) {
    expect(() => validateChecksConfiguration({ ...config, ...change })).toThrow()
  }
})

it('generates only a dispatch workflow, with source nested outside workflow discovery', () => {
  const text = checksWorkflow()
  const parsed = parse(text)
  expect(Object.keys(parsed.on)).toEqual(['workflow_dispatch'])
  expect(Object.keys(parsed.jobs)).toEqual(['typecheck'])
  expect(parsed.permissions).toEqual({ contents: 'read' })
  expect(parsed.jobs.typecheck['timeout-minutes']).toBe(30)
  expect(text).toContain('workflow_dispatch:')
  expect(text).not.toMatch(/(?:^|\n)  (?:push|pull_request|schedule):/)
  expect(text).toContain("NODE_OPTIONS: '--max-old-space-size=6144'")
  expect(text).toContain("node-version: '24.22.2'")
  expect(text).toContain('contents: read')
  expect(text).toContain('working-directory: source')
  expect(text).toContain('test "$(git rev-parse HEAD:source)" = "$SOURCE_TREE"')
  expect(text).toContain('persist-credentials: false')
  expect(text).not.toContain('secrets.')
})
