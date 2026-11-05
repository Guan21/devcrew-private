import { resolve } from 'node:path'
import process from 'node:process'
import {
  CHECKS_REPO,
  CHECKS_WORKFLOW_PATH,
  CHECKOUT_ACTION,
  NODE_ACTION,
  checksWorkflow,
  validateChecksConfiguration
} from './devcrew-local-codex-ci-workflow.mjs'

// Call only after the Owner authorizes an additional private source destination.
export async function provisionChecksRepository(command, root) {
  const api = async (path, method = 'GET', data) => {
    const args = [
      'api',
      path,
      '--hostname',
      'github.com',
      '--method',
      method,
      '-H',
      'X-GitHub-Api-Version: 2026-03-10'
    ]
    if (data !== undefined) {
      args.push('--input', '-')
    }
    const output = await command(
      'gh',
      args,
      root,
      data === undefined ? undefined : JSON.stringify(data),
      30_000
    )
    return output.trim() ? JSON.parse(output) : null
  }
  if ((await api('user')).login !== 'Guan21') {
    throw new Error('Provisioning requires the approved repository owner')
  }
  const repo = await api('user/repos', 'POST', {
    name: CHECKS_REPO.split('/')[1],
    private: true,
    auto_init: false,
    description: 'Owner-only DevCrew immutable source typechecks',
    has_issues: false,
    has_projects: false,
    has_wiki: false
  })
  if (repo.full_name !== CHECKS_REPO || repo.private !== true || repo.owner.type !== 'User') {
    throw new Error(
      'Created checks repository identity differs from the approved private destination'
    )
  }
  const prefix = `repos/${CHECKS_REPO}`
  const file = await api(`${prefix}/contents/${CHECKS_WORKFLOW_PATH}`, 'PUT', {
    message:
      'Keep automated Worker checks isolated from product deployment workflows\n\nConfidence: high\nScope-risk: narrow',
    branch: 'main',
    content: Buffer.from(checksWorkflow()).toString('base64')
  })
  await api(`${prefix}/actions/permissions/workflow`, 'PUT', {
    default_workflow_permissions: 'read',
    can_approve_pull_request_reviews: false
  })
  await api(`${prefix}/actions/permissions`, 'PUT', {
    enabled: true,
    allowed_actions: 'selected',
    sha_pinning_required: true
  })
  const patterns = [`actions/checkout@${CHECKOUT_ACTION}`, `actions/setup-node@${NODE_ACTION}`]
  await api(`${prefix}/actions/permissions/selected-actions`, 'PUT', {
    github_owned_allowed: false,
    verified_allowed: false,
    patterns_allowed: patterns
  })
  const [inventory, meta, token, policy, allowed, secrets, environments, ref] = await Promise.all([
    api(`${prefix}/actions/workflows?per_page=100`),
    api(prefix),
    api(`${prefix}/actions/permissions/workflow`),
    api(`${prefix}/actions/permissions`),
    api(`${prefix}/actions/permissions/selected-actions`),
    api(`${prefix}/actions/secrets?per_page=1`),
    api(`${prefix}/environments?per_page=1`),
    api(`${prefix}/git/ref/heads/main`)
  ])
  const workflow = inventory.workflows?.[0]
  if (
    inventory.total_count !== 1 ||
    inventory.workflows.length !== 1 ||
    workflow.path !== CHECKS_WORKFLOW_PATH ||
    workflow.state !== 'active' ||
    meta.id !== repo.id ||
    meta.private !== true ||
    meta.default_branch !== 'main' ||
    ref.object.sha !== file.commit.sha ||
    token.default_workflow_permissions !== 'read' ||
    token.can_approve_pull_request_reviews !== false ||
    policy.enabled !== true ||
    policy.allowed_actions !== 'selected' ||
    policy.sha_pinning_required !== true ||
    allowed.github_owned_allowed !== false ||
    allowed.verified_allowed !== false ||
    JSON.stringify([...allowed.patterns_allowed].sort()) !== JSON.stringify(patterns.sort()) ||
    secrets.total_count !== 0 ||
    environments.total_count !== 0
  ) {
    throw new Error('Checks repository provisioning requires reconciliation before adoption')
  }
  return validateChecksConfiguration({
    repository: CHECKS_REPO,
    repositoryId: repo.id,
    workflowId: workflow.id,
    workflowSha: file.commit.sha
  })
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  if (process.argv.slice(2).join(',') !== '--execute-owner-approved') {
    throw new Error(
      'Use --execute-owner-approved only after explicit source-transfer authorization'
    )
  }
  const { createCommandRunner } = await import('./devcrew-local-codex-runtime.mjs')
  const root = resolve(process.cwd())
  const command = await createCommandRunner(root)
  console.log(JSON.stringify(await provisionChecksRepository(command, root), null, 2))
}
