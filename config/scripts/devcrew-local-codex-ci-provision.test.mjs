import { expect, it } from 'vitest'
import { provisionChecksRepository } from './devcrew-local-codex-ci-provision.mjs'
import { checksWorkflow } from './devcrew-local-codex-ci-workflow.mjs'

it('refuses provisioning under an unexpected account before creating anything', async () => {
  const paths = []
  await expect(
    provisionChecksRepository(async (_binary, args) => {
      paths.push(args[1])
      return '{"login":"other-account"}'
    }, 'unused')
  ).rejects.toThrow(/approved repository owner/)
  expect(paths).toEqual(['user'])
})

it('provisions only the private dispatch repository and returns exact reviewed IDs', async () => {
  const calls = []
  const prefix = 'repos/Guan21/devcrew-checks-private'
  const patterns = [
    'actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803',
    'actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38'
  ]
  const repo = {
    id: 123,
    full_name: 'Guan21/devcrew-checks-private',
    private: true,
    owner: { type: 'User' },
    default_branch: 'main'
  }
  const sha = 'a'.repeat(40)
  const command = async (_binary, args, _cwd, input) => {
    const path = args[1]
    const method = args[args.indexOf('--method') + 1]
    const data = input && JSON.parse(input)
    calls.push({ path, method, data })
    expect(args).toContain('github.com')
    if (path === 'user') {
      return '{"login":"Guan21"}'
    }
    if (path === 'user/repos') {
      expect(data.private).toBe(true)
      expect(data.auto_init).toBe(false)
      return JSON.stringify(repo)
    }
    if (path.includes('/contents/')) {
      expect(Buffer.from(data.content, 'base64').toString()).toBe(checksWorkflow())
      return JSON.stringify({ commit: { sha } })
    }
    if (method === 'PUT') {
      return ''
    }
    if (path === prefix) {
      return JSON.stringify(repo)
    }
    if (path.endsWith('/git/ref/heads/main')) {
      return JSON.stringify({ object: { sha } })
    }
    if (path.includes('/actions/workflows?')) {
      return JSON.stringify({
        total_count: 1,
        workflows: [{ id: 456, path: '.github/workflows/worker-typechecks.yml', state: 'active' }]
      })
    }
    if (path.endsWith('/actions/permissions/workflow')) {
      return '{"default_workflow_permissions":"read","can_approve_pull_request_reviews":false}'
    }
    if (path.endsWith('/actions/permissions')) {
      return '{"enabled":true,"allowed_actions":"selected","sha_pinning_required":true}'
    }
    if (path.endsWith('/actions/permissions/selected-actions')) {
      return JSON.stringify({
        github_owned_allowed: false,
        verified_allowed: false,
        patterns_allowed: patterns
      })
    }
    if (path.includes('/secrets?') || path.includes('/environments?')) {
      return '{"total_count":0}'
    }
    throw new Error(`Unexpected provisioning call: ${path}`)
  }
  expect(await provisionChecksRepository(command, 'unused')).toEqual({
    repository: repo.full_name,
    repositoryId: 123,
    workflowId: 456,
    workflowSha: sha
  })
  expect(calls.some(({ path }) => path.includes('devcrew-private'))).toBe(false)
})
