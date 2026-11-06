import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runDedicatedTypechecks } from './devcrew-local-codex-ci-repository.mjs'
import { checksWorkflow } from './devcrew-local-codex-ci-workflow.mjs'

it('transports a parentless source tree and verifies the unique dispatch without toggling Actions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'devcrew-dedicated-ci-'))
  const calls = []
  let snapshot
  let request
  let observations = 0
  const stages = []
  const config = {
    repository: 'Guan21/devcrew-checks-private',
    repositoryId: 123,
    workflowId: 456,
    workflowSha: 'a'.repeat(40)
  }
  const git = (args, input) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      input,
      env: process.env
    })
  try {
    git(['init', '--quiet'])
    writeFileSync(join(root, 'source.ts'), 'export const value = 1\n')
    git(['add', '--', 'source.ts'])
    const tree = git(['write-tree']).trim()
    const source = git([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit-tree',
      tree,
      '-m',
      'fixture'
    ]).trim()
    const command = async (binary, args, _cwd, input) => {
      calls.push({ binary, args, input })
      if (binary === 'git') {
        if (args.includes('push')) {
          snapshot = args.at(-1).split(':')[0]
          expect(stages.at(-1)).toMatchObject({ stage: 'prepared', snapshotSha: snapshot })
          expect(args.at(-2)).toBe('https://github.com/Guan21/devcrew-checks-private.git')
          expect(git(['cat-file', '-p', snapshot])).not.toContain('\nparent ')
          expect(git(['ls-tree', '--name-only', snapshot]).trim()).toBe('source')
          return ''
        }
        return git(args.slice(2), input)
      }
      const path = args[1].replace('repos/Guan21/devcrew-checks-private', '')
      const method = args[args.indexOf('--method') + 1]
      expect(args).toContain('github.com')
      if (method !== 'GET') {
        expect(stages.at(-1)).toMatchObject({ stage: 'dispatching', snapshotSha: snapshot })
        expect(path).toBe('/actions/workflows/456/dispatches')
        expect(method).toBe('POST')
        request = JSON.parse(input).inputs
        expect(request.snapshot_sha).toBe(snapshot)
        expect(request.source_tree).toBe(tree)
        return '{"workflow_run_id":789}'
      }
      if (path === '') {
        return JSON.stringify({
          id: 123,
          full_name: config.repository,
          private: true,
          owner: { login: 'Guan21', type: 'User' },
          default_branch: 'main'
        })
      }
      if (path.startsWith('/contents/')) {
        return JSON.stringify({
          encoding: 'base64',
          content: Buffer.from(checksWorkflow()).toString('base64')
        })
      }
      if (path.startsWith('/actions/workflows?')) {
        return JSON.stringify({
          total_count: 1,
          workflows: [{ id: 456, path: '.github/workflows/worker-typechecks.yml', state: 'active' }]
        })
      }
      if (path === '/git/ref/heads/main') {
        return JSON.stringify({ object: { sha: config.workflowSha } })
      }
      if (path === '/actions/permissions/workflow') {
        return '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}'
      }
      if (path.includes('/secrets?') || path.includes('/environments?')) {
        return '{"total_count":0}'
      }
      if (path === `/git/commits/${snapshot}`) {
        return JSON.stringify({
          sha: snapshot,
          tree: { sha: git(['rev-parse', `${snapshot}^{tree}`]).trim() },
          parents: []
        })
      }
      if (path.startsWith('/git/trees/')) {
        return JSON.stringify({ tree: [{ path: 'source', type: 'tree', sha: tree }] })
      }
      const run = {
        id: 789,
        workflow_id: 456,
        repository: { id: 123 },
        head_repository: { id: 123 },
        event: 'workflow_dispatch',
        run_attempt: 1,
        path: '.github/workflows/worker-typechecks.yml',
        head_sha: config.workflowSha,
        head_branch: 'main',
        display_title: `worker-${request.request_id}`,
        status: 'completed',
        conclusion: 'success'
      }
      if (path === '/actions/runs/789') {
        observations++
        return JSON.stringify(
          observations === 1
            ? {
                ...run,
                status: 'queued',
                conclusion: null,
                display_title: 'Worker isolated typechecks'
              }
            : run
        )
      }
      if (path === '/actions/runs/789/attempts/1/jobs?per_page=100') {
        return JSON.stringify({
          total_count: 1,
          jobs: [
            {
              id: 111,
              run_id: 789,
              run_attempt: 1,
              head_sha: config.workflowSha,
              head_branch: 'main',
              name: `typecheck (${request.request_id})`,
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
          ]
        })
      }
      throw new Error(`Unexpected API call: ${path}`)
    }
    expect(
      await runDedicatedTypechecks(source, command, root, config, async (pending) => {
        stages.push(pending)
      })
    ).toMatchObject({
      sourceSha: source,
      sourceTree: tree,
      snapshotSha: snapshot,
      runId: 789,
      jobId: 111
    })
    expect(
      calls.filter(
        ({ binary, args }) => binary === 'gh' && args[args.indexOf('--method') + 1] !== 'GET'
      )
    ).toHaveLength(1)
    expect(observations).toBe(2)
    expect(stages.map(({ stage }) => stage)).toEqual(['prepared', 'dispatching', 'dispatched'])
    expect(stages.at(-1).runId).toBe(789)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
