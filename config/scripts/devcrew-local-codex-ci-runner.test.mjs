import assert from 'node:assert/strict'
import { test } from 'vitest'
import {
  runIsolatedTypechecks,
  verifyIsolatedTypecheckRun
} from './devcrew-local-codex-ci-runner.mjs'

function completedRun() {
  const sourceSha = 'a'.repeat(40)
  const workflowSha = 'b'.repeat(40)
  const branch = 'ci/phase2-node-isolated-fixture'
  const run = {
    id: 123,
    workflow_id: 407719938,
    repository: { id: 1434522399 },
    head_repository: { id: 1434522399 },
    event: 'push',
    path: '.github/workflows/phase2-isolated-node.yml',
    head_sha: workflowSha,
    head_branch: branch,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success'
  }
  const job = {
    id: 456,
    run_id: run.id,
    run_attempt: 1,
    head_sha: workflowSha,
    head_branch: branch,
    name: `typecheck (${sourceSha})`,
    labels: ['ubuntu-24.04'],
    runner_group_name: 'GitHub Actions',
    status: 'completed',
    conclusion: 'success',
    steps: [
      'Checkout immutable product source',
      'Verify checkout',
      'Node 24',
      'Pinned package manager',
      'Frozen dependency install without lifecycle scripts',
      'Original Node typecheck',
      'Original Web typecheck'
    ].map((name) => ({ name, status: 'completed', conclusion: 'success' }))
  }
  return {
    expected: { sourceSha, workflowSha, branch, workflowId: run.workflow_id },
    run,
    job,
    jobs: { total_count: 1, jobs: [job] }
  }
}

test('accepts the first successful exact-source job of the pinned isolated workflow', () => {
  const { expected, run, job, jobs } = completedRun()
  assert.deepEqual(verifyIsolatedTypecheckRun(expected, run, jobs), {
    sourceSha: expected.sourceSha,
    runId: run.id,
    workflowSha: expected.workflowSha,
    jobId: job.id
  })
})

test('rejects a different source, workflow commit, repository, attempt or runner', () => {
  const cases = [
    ({ job }) => (job.name = `typecheck (${'c'.repeat(40)})`),
    ({ run }) => (run.head_sha = 'c'.repeat(40)),
    ({ run }) => (run.head_repository.id = 999),
    ({ run }) => (run.run_attempt = 2),
    ({ job }) => (job.run_id = 99),
    ({ job }) => (job.run_attempt = 2),
    ({ job }) => (job.runner_group_name = 'self-hosted')
  ]
  for (const mutate of cases) {
    const fixture = completedRun()
    mutate(fixture)
    assert.throws(() => verifyIsolatedTypecheckRun(fixture.expected, fixture.run, fixture.jobs))
  }
})

test('cannot replace a missing or skipped Web check with a green run conclusion', () => {
  const { expected, run, job, jobs } = completedRun()
  job.steps.at(-1).conclusion = 'skipped'
  assert.throws(() => verifyIsolatedTypecheckRun(expected, run, jobs), /typecheck/i)
  job.steps.pop()
  assert.throws(() => verifyIsolatedTypecheckRun(expected, run, jobs), /typecheck/i)
})

test('preflight refuses an already enabled repository before any mutation', async () => {
  const reads = []
  const command = async (binary, args) => {
    assert.equal(binary, 'gh')
    assert.equal(args[3], 'GET')
    reads.push(args[1])
    if (args[1] === 'repos/Guan21/devcrew-private') {
      return JSON.stringify({
        id: 1434522399,
        full_name: 'Guan21/devcrew-private',
        private: true,
        owner: { type: 'User' },
        default_branch: 'main',
        permissions: { admin: true }
      })
    }
    assert.equal(args[1], 'repos/Guan21/devcrew-private/actions/permissions')
    return '{"enabled":true}'
  }
  await assert.rejects(runIsolatedTypechecks('a'.repeat(40), command, process.cwd()), /disabled/i)
  assert.equal(reads.length, 2)
})

test('triggers only the reviewed workflow and closes Actions after success or failed evidence', async () => {
  for (const webConclusion of ['success', 'skipped']) {
    const { expected, run, job, jobs } = completedRun()
    job.steps.at(-1).conclusion = webConclusion
    const main = 'c'.repeat(40)
    const prepared = 'd'.repeat(40)
    const tree = 'e'.repeat(40)
    const workflow = run.path
    const legacy = '.github/workflows/deploy.yml'
    let branchRef
    let workflowText
    let enabled = false
    let safeState = 'disabled_manually'
    let pushed = false
    let selected
    const command = async (binary, args, _cwd, input) => {
      if (binary === 'git') {
        if (args.includes('rev-parse')) {
          return prepared
        }
        if (args.includes('commit-tree')) {
          return expected.workflowSha
        }
        if (args.includes('push')) {
          assert.equal(enabled, true)
          assert.equal(safeState, 'active')
          assert.equal(args.at(-1), `${expected.workflowSha}:${branchRef}`)
          pushed = true
        }
        return ''
      }
      const path = args[1].slice('repos/Guan21/devcrew-private'.length)
      const request = input && JSON.parse(input)
      let response
      if (path === '') {
        response = {
          id: 1434522399,
          full_name: 'Guan21/devcrew-private',
          private: true,
          owner: { type: 'User' },
          default_branch: 'main',
          permissions: { admin: true }
        }
      } else if (path === '/actions/permissions') {
        if (request) {
          enabled = request.enabled
        }
        response = { enabled, allowed_actions: 'selected', sha_pinning_required: true }
      } else if (path === '/actions/permissions/selected-actions') {
        if (request) {
          selected = request
        }
        response = selected
      } else if (path === '/actions/permissions/workflow') {
        response = { default_workflow_permissions: 'read', can_approve_pull_request_reviews: false }
      } else if (path === '/actions/workflows?per_page=100') {
        response = {
          total_count: 2,
          workflows: [
            { id: 12, path: legacy, state: 'disabled_manually' },
            { id: expected.workflowId, path: workflow, state: safeState }
          ]
        }
      } else if (path === `/actions/workflows/${expected.workflowId}/enable`) {
        safeState = 'active'
      } else if (path === `/actions/workflows/${expected.workflowId}/disable`) {
        safeState = 'disabled_manually'
      } else if (path.startsWith('/actions/runs?status=')) {
        response = { total_count: 0 }
      } else if (path.startsWith('/actions/runs?')) {
        response = { total_count: pushed ? 1 : 0, workflow_runs: pushed ? [run] : [] }
      } else if (path === `/actions/runs/${run.id}/attempts/1/jobs?per_page=100`) {
        response = jobs
      } else if (path === '/git/ref/heads/main') {
        response = { object: { sha: main } }
      } else if (path.startsWith('/git/ref/heads/ci/')) {
        response = { object: { sha: expected.workflowSha } }
      } else if (path === `/git/commits/${main}`) {
        response = { tree: { sha: tree } }
      } else if (path === '/git/trees') {
        if (request.tree[0].content) {
          workflowText = request.tree[0].content
        }
        response = { sha: tree }
      } else if (path === '/git/commits') {
        response = { sha: prepared }
      } else if (path === '/git/refs') {
        branchRef = request.ref
        expected.branch = run.head_branch = job.head_branch = branchRef.slice('refs/heads/'.length)
      } else if (path === `/contents/.github/workflows?ref=${main}`) {
        response = [{ type: 'file', path: legacy }]
      } else if (path === `/contents/.github/workflows?ref=${prepared}`) {
        response = [{ type: 'file', path: workflow }]
      } else if (path === `/contents/${workflow}?ref=${prepared}`) {
        assert.match(workflowText, new RegExp(`ref: ${expected.sourceSha}`))
        assert.match(workflowText, /permissions:\n  contents: read/)
        response = { encoding: 'base64', content: Buffer.from(workflowText).toString('base64') }
      } else if (path === `/contents/package.json?ref=${expected.sourceSha}`) {
        const manifest = {
          packageManager: `pnpm@12.0.0+sha512.${'a'.repeat(128)}`,
          scripts: {
            'typecheck:node': 'tsc --noEmit -p config/tsconfig.node.json',
            'typecheck:web': 'tsc --noEmit -p config/tsconfig.tc.web.json'
          }
        }
        response = {
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(manifest)).toString('base64')
        }
      } else if (path === '/actions/secrets?per_page=1' || path === '/environments?per_page=1') {
        response = { total_count: 0 }
      } else {
        assert.fail(`Unexpected endpoint: ${path}`)
      }
      return response === undefined ? '' : JSON.stringify(response)
    }
    const result = runIsolatedTypechecks(expected.sourceSha, command, process.cwd())
    if (webConclusion === 'success') {
      assert.equal((await result).runId, run.id)
    } else {
      await assert.rejects(result, /Missing successful isolated typecheck step/)
    }
    assert.equal(pushed, true)
    assert.equal(enabled, false)
    assert.equal(safeState, 'disabled_manually')
  }
})
