import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import {
  CHECKS_REPO,
  CHECKS_WORKFLOW_PATH,
  checksWorkflow,
  validateChecksConfiguration,
  verifyChecksReceipt
} from './devcrew-local-codex-ci-workflow.mjs'

const SHA = /^[0-9a-f]{40}$/

export async function runDedicatedTypechecks(sourceSha, command, root, config) {
  validateChecksConfiguration(config)
  if (!SHA.test(sourceSha)) {
    throw new Error('Dedicated CI source must be an immutable commit')
  }
  const api = async (path = '', method = 'GET', data) => {
    const args = [
      'api',
      `repos/${CHECKS_REPO}${path}`,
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
  const meta = await api()
  if (
    meta.id !== config.repositoryId ||
    meta.full_name !== CHECKS_REPO ||
    meta.private !== true ||
    meta.owner?.login !== 'Guan21' ||
    meta.owner?.type !== 'User' ||
    meta.default_branch !== 'main'
  ) {
    throw new Error('Dedicated CI repository identity or visibility changed')
  }
  const preflight = async () => {
    const [workflows, secrets, environments, ref, file, permissions] = await Promise.all([
      api('/actions/workflows?per_page=100'),
      api('/actions/secrets?per_page=1'),
      api('/environments?per_page=1'),
      api('/git/ref/heads/main'),
      api(`/contents/${CHECKS_WORKFLOW_PATH}?ref=${config.workflowSha}`),
      api('/actions/permissions/workflow')
    ])
    if (
      workflows.total_count !== 1 ||
      workflows.workflows.length !== 1 ||
      workflows.workflows[0].id !== config.workflowId ||
      workflows.workflows[0].path !== CHECKS_WORKFLOW_PATH ||
      workflows.workflows[0].state !== 'active' ||
      secrets.total_count !== 0 ||
      environments.total_count !== 0 ||
      ref.object.sha !== config.workflowSha ||
      file.encoding !== 'base64' ||
      Buffer.from(file.content, 'base64').toString('utf8') !== checksWorkflow() ||
      permissions.default_workflow_permissions !== 'read' ||
      permissions.can_approve_pull_request_reviews !== false
    ) {
      throw new Error('Dedicated CI workflow, secrets or permissions changed')
    }
  }
  await preflight()
  const git = (...args) => command('git', ['-C', root, ...args], root, undefined, 120_000)
  const sourceTree = (await git('rev-parse', `${sourceSha}^{tree}`)).trim()
  if (!SHA.test(sourceTree)) {
    throw new Error('Dedicated CI source tree is unavailable')
  }
  const wrapperTree = (
    await command('git', ['-C', root, 'mktree'], root, `040000 tree ${sourceTree}\tsource\n`)
  ).trim()
  if (!SHA.test(wrapperTree)) {
    throw new Error('Invalid dedicated CI wrapper tree')
  }
  const requestId = randomUUID()
  const snapshotSha = (
    await git(
      '-c',
      'user.name=DevCrew CI',
      '-c',
      'user.email=47747210+Guan21@users.noreply.github.com',
      'commit-tree',
      wrapperTree,
      '-m',
      `Carry the approved source snapshot for check ${requestId}\n\nScope-risk: narrow`
    )
  ).trim()
  if (!SHA.test(snapshotSha)) {
    throw new Error('Invalid dedicated CI snapshot')
  }
  await git(
    '-c',
    'credential.helper=',
    '-c',
    'credential.helper=!gh auth git-credential',
    'push',
    `https://github.com/${CHECKS_REPO}.git`,
    `${snapshotSha}:refs/heads/source/${requestId}`
  )
  const remote = await api(`/git/commits/${snapshotSha}`)
  const tree = await api(`/git/trees/${remote.tree.sha}`)
  if (
    remote.sha !== snapshotSha ||
    remote.parents.length !== 0 ||
    tree.tree.length !== 1 ||
    tree.tree[0].path !== 'source' ||
    tree.tree[0].type !== 'tree' ||
    tree.tree[0].sha !== sourceTree
  ) {
    throw new Error('Dedicated CI snapshot differs from the approved source tree')
  }
  await preflight()
  const response = await api(`/actions/workflows/${config.workflowId}/dispatches`, 'POST', {
    ref: 'main',
    inputs: { request_id: requestId, snapshot_sha: snapshotSha, source_tree: sourceTree }
  })
  const runId = response?.workflow_run_id
  if (!Number.isSafeInteger(runId) || runId < 1) {
    throw new Error('Dispatch acknowledgement did not include a unique workflow run ID')
  }
  const expected = { runId, requestId, snapshotSha, sourceSha, sourceTree }
  const deadline = Date.now() + 35 * 60_000
  while (Date.now() < deadline) {
    const run = await api(`/actions/runs/${runId}`)
    if (run.status === 'completed') {
      const jobs = await api(`/actions/runs/${runId}/attempts/1/jobs?per_page=100`)
      return verifyChecksReceipt(config, expected, run, jobs)
    }
    if (
      run.repository?.id !== config.repositoryId ||
      run.head_sha !== config.workflowSha ||
      run.event !== 'workflow_dispatch' ||
      run.display_title !== `worker-${requestId}`
    ) {
      throw new Error('Dispatched run identity changed')
    }
    await delay(15_000)
  }
  throw new Error(`Dedicated CI observation timed out for run ${runId}`)
}
