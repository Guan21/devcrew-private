import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const REPO = 'Guan21/devcrew-private'
const REPO_ID = 1434522399
const REMOTE = `https://github.com/${REPO}.git`
const WORKFLOW = '.github/workflows/phase2-isolated-node.yml'
const WORKFLOW_ID = 407719938
const CHECKOUT = 'd23441a48e516b6c34aea4fa41551a30e30af803'
const SETUP_NODE = '249970729cb0ef3589644e2896645e5dc5ba9c38'
const SHA = /^[0-9a-f]{40}$/
const REQUIRED_STEPS = [
  'Checkout immutable product source',
  'Verify checkout',
  'Node 24',
  'Pinned package manager',
  'Frozen dependency install without lifecycle scripts',
  'Original Node typecheck',
  'Original Web typecheck'
]

function requireCondition(condition, message) {
  if (!condition) {
    throw new Error(message)
  }
}

function matchingRun(expected, run) {
  return (
    Number.isSafeInteger(run?.id) &&
    run.id > 0 &&
    run.workflow_id === expected.workflowId &&
    run.repository?.id === REPO_ID &&
    run.head_repository?.id === REPO_ID &&
    run.event === 'push' &&
    run.path === WORKFLOW &&
    run.head_sha === expected.workflowSha &&
    run.head_branch === expected.branch &&
    run.run_attempt === 1
  )
}

export function verifyIsolatedTypecheckRun(expected, run, jobs) {
  requireCondition(
    matchingRun(expected, run) && run.status === 'completed' && run.conclusion === 'success',
    'Isolated typecheck run is mismatched or did not succeed'
  )
  const job = jobs.jobs?.[0]
  requireCondition(
    jobs.total_count === 1 &&
      jobs.jobs.length === 1 &&
      Number.isSafeInteger(job?.id) &&
      job.id > 0 &&
      job.run_id === run.id &&
      job.run_attempt === 1 &&
      job.head_sha === expected.workflowSha &&
      job.head_branch === expected.branch &&
      job.name === `typecheck (${expected.sourceSha})` &&
      job.runner_group_name === 'GitHub Actions' &&
      job.labels?.length === 1 &&
      job.labels[0] === 'ubuntu-24.04' &&
      job.status === 'completed' &&
      job.conclusion === 'success',
    'Isolated typecheck job is mismatched or did not succeed'
  )
  for (const name of REQUIRED_STEPS) {
    const steps = job.steps?.filter((step) => step.name === name)
    requireCondition(
      steps?.length === 1 && steps[0].status === 'completed' && steps[0].conclusion === 'success',
      `Missing successful isolated typecheck step: ${name}`
    )
  }
  return {
    sourceSha: expected.sourceSha,
    runId: run.id,
    workflowSha: expected.workflowSha,
    jobId: job.id
  }
}

function workflowText(sourceSha, branch) {
  return `name: Phase 2 isolated Node typecheck
on:
  push:
    branches: ['${branch}']
permissions:
  contents: read
jobs:
  typecheck:
    name: typecheck (${sourceSha})
    if: github.repository == '${REPO}' && github.ref == 'refs/heads/${branch}'
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    env:
      CI: 'true'
      ORCA_BACKGROUND_LAUNCH: '1'
      NODE_OPTIONS: '--max-old-space-size=5120'
      npm_config_ignore_scripts: 'true'
      PNPM_CONFIG_IGNORE_SCRIPTS: 'true'
      PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false'
      PNPM_CONFIG_ENABLE_PRE_POST_SCRIPTS: 'false'
    steps:
      - name: Checkout immutable product source
        uses: actions/checkout@${CHECKOUT}
        with:
          repository: ${REPO}
          ref: ${sourceSha}
          fetch-depth: 1
          persist-credentials: false
          submodules: false
          lfs: false
      - name: Verify checkout
        run: |
          set -euo pipefail
          test "$(git rev-parse HEAD)" = "${sourceSha}"
      - name: Node 24
        uses: actions/setup-node@${SETUP_NODE}
        with:
          node-version: '24'
          package-manager-cache: false
      - name: Pinned package manager
        run: |
          test "$(corepack pnpm --version)" = '12.0.0'
          test "$(corepack pnpm config get verifyDepsBeforeRun)" = 'false'
          test "$(corepack pnpm config get ignoreScripts)" = 'true'
      - name: Frozen dependency install without lifecycle scripts
        id: dependencies
        run: |
          corepack pnpm install --frozen-lockfile --ignore-scripts
          git diff --exit-code -- package.json pnpm-lock.yaml pnpm-workspace.yaml
      - name: Original Node typecheck
        run: corepack pnpm run typecheck:node
      - name: Original Web typecheck
        if: \${{ !cancelled() && steps.dependencies.conclusion == 'success' }}
        run: corepack pnpm run typecheck:web
`
}

async function requireInactiveRuns(api) {
  for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
    const runs = await api(`/actions/runs?status=${status}&per_page=1`)
    requireCondition(runs.total_count === 0, 'Repository already has active Actions runs')
  }
}

async function requireIsolation(api, main, safeState = 'disabled_manually') {
  const inventory = await api('/actions/workflows?per_page=100')
  const files = await api(`/contents/.github/workflows?ref=${main}`)
  const paths = new Set(
    files
      .filter((file) => file.type === 'file' && /\.ya?ml$/i.test(file.path))
      .map((file) => file.path)
  )
  requireCondition(
    inventory.total_count === inventory.workflows.length &&
      inventory.total_count === paths.size + 1 &&
      !paths.has(WORKFLOW) &&
      inventory.workflows.some(
        (item) => item.id === WORKFLOW_ID && item.path === WORKFLOW && item.state === safeState
      ) &&
      inventory.workflows.every((item) =>
        item.id === WORKFLOW_ID
          ? item.path === WORKFLOW && item.state === safeState
          : paths.delete(item.path) && item.state === 'disabled_manually'
      ) &&
      paths.size === 0,
    'Inherited workflow registry differs from the disabled default branch inventory'
  )
  const [secrets, environments, token, ref] = await Promise.all([
    api('/actions/secrets?per_page=1'),
    api('/environments?per_page=1'),
    api('/actions/permissions/workflow'),
    api('/git/ref/heads/main')
  ])
  requireCondition(
    secrets.total_count === 0 &&
      environments.total_count === 0 &&
      token.default_workflow_permissions === 'read' &&
      token.can_approve_pull_request_reviews === false &&
      ref.object.sha === main,
    'Repository secrets, environments, token policy or default branch changed'
  )
}

async function requireApprovedTypecheckScripts(api, sourceSha) {
  const file = await api(`/contents/package.json?ref=${sourceSha}`)
  requireCondition(file.encoding === 'base64', 'Source package manifest is unavailable')
  const manifest = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'))
  requireCondition(
    /^pnpm@12\.0\.0\+sha512\.[0-9a-f]{128}$/.test(manifest.packageManager) &&
      manifest.scripts?.['typecheck:node'] === 'tsc --noEmit -p config/tsconfig.node.json' &&
      manifest.scripts?.['typecheck:web'] === 'tsc --noEmit -p config/tsconfig.tc.web.json',
    'Source typecheck scripts or package manager differ from the approved commands'
  )
}

// The parent Worker session lock serializes this repository-wide Actions window.
export async function runIsolatedTypechecks(sourceSha, command, root) {
  requireCondition(typeof sourceSha === 'string' && SHA.test(sourceSha), 'Invalid CI source SHA')
  const api = async (path = '', method = 'GET', data) => {
    const args = ['api', `repos/${REPO}${path}`, '--method', method, '--hostname', 'github.com']
    if (data !== undefined) {
      args.push('--input', '-')
    }
    const stdout = await command(
      'gh',
      args,
      root,
      data === undefined ? undefined : JSON.stringify(data),
      30_000
    )
    return stdout.trim() ? JSON.parse(stdout) : null
  }
  const meta = await api()
  requireCondition(
    meta.id === REPO_ID &&
      meta.full_name === REPO &&
      meta.private === true &&
      meta.owner.type === 'User' &&
      meta.permissions.admin === true &&
      meta.default_branch === 'main',
    'Isolated typechecks require administration of the pinned private repository'
  )
  requireCondition(
    (await api('/actions/permissions')).enabled === false,
    'Repository Actions must be disabled'
  )
  const main = (await api('/git/ref/heads/main')).object.sha
  requireCondition(SHA.test(main), 'Invalid default branch SHA')
  await requireIsolation(api, main)
  await requireInactiveRuns(api)
  await requireApprovedTypecheckScripts(api, sourceSha)

  const branch = `ci/phase2-node-isolated-${randomUUID()}`
  const branchRef = `refs/heads/${branch}`
  const workflow = workflowText(sourceSha, branch)
  const dir = mkdtempSync(join(tmpdir(), 'devcrew-ci-'))
  const git = (...args) => command('git', args, dir, undefined, 120_000)
  const authenticatedGit = (...args) =>
    git('-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential', ...args)
  let activationAttempted = false
  let expected
  let ownedRun
  try {
    const mainTree = (await api(`/git/commits/${main}`)).tree.sha
    const cleanWorkflows = await api('/git/trees', 'POST', {
      tree: [{ path: WORKFLOW.split('/').at(-1), mode: '100644', type: 'blob', content: workflow }]
    })
    const cleanTree = await api('/git/trees', 'POST', {
      base_tree: mainTree,
      tree: [{ path: '.github/workflows', mode: '040000', type: 'tree', sha: cleanWorkflows.sha }]
    })
    const prepared = await api('/git/commits', 'POST', {
      message:
        'Keep inherited workflows outside Worker typechecks\n\nConstraint: Only the isolated typecheck workflow is present\nScope-risk: narrow',
      tree: cleanTree.sha,
      parents: [main]
    })
    requireCondition(
      SHA.test(prepared.sha) && SHA.test(cleanTree.sha),
      'Invalid isolated workflow Git object'
    )
    await api('/git/refs', 'POST', { ref: branchRef, sha: prepared.sha })
    const remoteFiles = await api(`/contents/.github/workflows?ref=${prepared.sha}`)
    const remoteWorkflow = await api(`/contents/${WORKFLOW}?ref=${prepared.sha}`)
    requireCondition(
      remoteFiles.length === 1 &&
        remoteFiles[0].path === WORKFLOW &&
        remoteWorkflow.encoding === 'base64' &&
        Buffer.from(remoteWorkflow.content, 'base64').toString('utf8') === workflow,
      'Isolated branch workflow tree or bytes differ from the Worker template'
    )
    await git('init', '--bare', '.')
    await authenticatedGit('fetch', '--depth=1', '--filter=blob:none', REMOTE, branchRef)
    requireCondition(
      (await git('rev-parse', 'FETCH_HEAD')).trim() === prepared.sha,
      'Prepared CI branch moved'
    )
    const workflowSha = (
      await git(
        '-c',
        'user.name=DevCrew Worker',
        '-c',
        'user.email=47747210+Guan21@users.noreply.github.com',
        'commit-tree',
        cleanTree.sha,
        '-p',
        prepared.sha,
        '-m',
        'Verify the pinned Worker candidate with both typechecks\n\nScope-risk: narrow'
      )
    ).trim()
    requireCondition(SHA.test(workflowSha), 'Invalid trigger commit')
    expected = { sourceSha, workflowSha, branch, workflowId: WORKFLOW_ID }
    const before = await api('/actions/runs?per_page=100')
    const seen = new Set(before.workflow_runs.map((run) => run.id))
    const newRuns = async () => {
      const page = await api('/actions/runs?per_page=100')
      const runs = page.workflow_runs.filter((run) => !seen.has(run.id))
      requireCondition(
        page.total_count <= before.total_count + 1 &&
          runs.length <= 1 &&
          runs.every((run) => matchingRun(expected, run)),
        'Unexpected run appeared during the isolated Actions window'
      )
      return runs
    }
    await requireIsolation(api, main)
    await requireInactiveRuns(api)
    requireCondition(
      (await api('/actions/permissions')).enabled === false,
      'Actions changed during preflight'
    )
    activationAttempted = true
    await api('/actions/permissions', 'PUT', {
      enabled: true,
      allowed_actions: 'selected',
      sha_pinning_required: true
    })
    const patterns = [`actions/checkout@${CHECKOUT}`, `actions/setup-node@${SETUP_NODE}`]
    await api('/actions/permissions/selected-actions', 'PUT', {
      github_owned_allowed: false,
      verified_allowed: false,
      patterns_allowed: patterns
    })
    const effective = await api('/actions/permissions')
    const allowed = await api('/actions/permissions/selected-actions')
    requireCondition(
      effective.enabled === true &&
        effective.allowed_actions === 'selected' &&
        effective.sha_pinning_required === true &&
        allowed.github_owned_allowed === false &&
        allowed.verified_allowed === false &&
        JSON.stringify([...allowed.patterns_allowed].sort()) === JSON.stringify(patterns.sort()),
      'Effective Actions policy differs from the isolated allowlist'
    )
    await requireIsolation(api, main)
    await api(`/actions/workflows/${WORKFLOW_ID}/enable`, 'PUT')
    await requireIsolation(api, main, 'active')
    requireCondition((await newRuns()).length === 0, 'Actions triggered before the isolated push')
    await authenticatedGit('push', REMOTE, `${workflowSha}:${branchRef}`)
    const current = await api(`/git/ref/heads/${branch}`)
    requireCondition(current.object.sha === workflowSha, 'Isolated workflow branch moved')
    const registrationDeadline = Date.now() + 3 * 60_000
    const deadline = Date.now() + 35 * 60_000
    while (Date.now() < deadline) {
      const [run] = await newRuns()
      if (run) {
        ownedRun = run
        if (run.status === 'completed') {
          return verifyIsolatedTypecheckRun(
            expected,
            run,
            await api(`/actions/runs/${run.id}/attempts/1/jobs?per_page=100`)
          )
        }
      }
      requireCondition(
        ownedRun || Date.now() < registrationDeadline,
        'Isolated typecheck run did not register'
      )
      await delay(15_000)
    }
    throw new Error('Isolated typecheck run exceeded its observation window')
  } finally {
    try {
      if (activationAttempted) {
        try {
          const run = (
            await api(`/actions/runs?head_sha=${expected.workflowSha}&per_page=100`)
          ).workflow_runs.find((item) => matchingRun(expected, item))
          if (run && run.status !== 'completed') {
            await api(`/actions/runs/${run.id}/force-cancel`, 'POST')
          }
        } finally {
          let closed = false
          for (let attempt = 0; attempt < 3 && !closed; attempt++) {
            try {
              await api('/actions/permissions', 'PUT', { enabled: false })
              closed = (await api('/actions/permissions')).enabled === false
            } catch {
              // Retry the safety shutdown if GitHub did not acknowledge the write.
            }
          }
          requireCondition(closed, 'CRITICAL: repository Actions shutdown was not verified')
          await api(`/actions/workflows/${WORKFLOW_ID}/disable`, 'PUT')
          await requireIsolation(api, main)
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
