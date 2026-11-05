const SHA = /^[0-9a-f]{40}$/
export const CHECKS_REPO = 'Guan21/devcrew-checks-private'
export const CHECKS_WORKFLOW_PATH = '.github/workflows/worker-typechecks.yml'
export const CHECKOUT_ACTION = 'd23441a48e516b6c34aea4fa41551a30e30af803'
export const NODE_ACTION = '249970729cb0ef3589644e2896645e5dc5ba9c38'

export function checksWorkflow() {
  return `name: Worker isolated typechecks
run-name: worker-\${{ inputs.request_id }}
on:
  workflow_dispatch:
    inputs:
      request_id:
        required: true
        type: string
      snapshot_sha:
        required: true
        type: string
      source_tree:
        required: true
        type: string
permissions:
  contents: read
concurrency:
  group: worker-typechecks
  cancel-in-progress: false
jobs:
  typecheck:
    name: typecheck (\${{ inputs.request_id }})
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    env:
      CI: 'true'
      ORCA_BACKGROUND_LAUNCH: '1'
      NODE_OPTIONS: '--max-old-space-size=6144'
      PNPM_CONFIG_IGNORE_SCRIPTS: 'true'
      npm_config_ignore_scripts: 'true'
      PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN: 'false'
      PNPM_CONFIG_ENABLE_PRE_POST_SCRIPTS: 'false'
    steps:
      - name: Validate request
        env:
          REQUEST_ID: \${{ inputs.request_id }}
          SNAPSHOT_SHA: \${{ inputs.snapshot_sha }}
          SOURCE_TREE: \${{ inputs.source_tree }}
        run: |
          set -euo pipefail
          [[ "$REQUEST_ID" =~ ^[0-9a-f-]{36}$ ]]
          [[ "$SNAPSHOT_SHA" =~ ^[0-9a-f]{40}$ ]]
          [[ "$SOURCE_TREE" =~ ^[0-9a-f]{40}$ ]]
      - name: Checkout immutable snapshot
        uses: actions/checkout@${CHECKOUT_ACTION}
        with:
          ref: \${{ inputs.snapshot_sha }}
          fetch-depth: 1
          persist-credentials: false
          submodules: false
          lfs: false
      - name: Verify snapshot tree
        env:
          SNAPSHOT_SHA: \${{ inputs.snapshot_sha }}
          SOURCE_TREE: \${{ inputs.source_tree }}
        run: |
          set -euo pipefail
          test "$(git rev-parse HEAD)" = "$SNAPSHOT_SHA"
          test "$(git ls-tree --name-only HEAD)" = 'source'
          test "$(git rev-parse HEAD:source)" = "$SOURCE_TREE"
          test "$(git cat-file -p HEAD | sed -n '/^parent /p')" = ''
      - name: Node 24
        uses: actions/setup-node@${NODE_ACTION}
        with:
          node-version: '24.22.2'
          package-manager-cache: false
      - name: Frozen dependencies
        id: dependencies
        working-directory: source
        run: |
          set -euo pipefail
          test "$(corepack pnpm --version)" = '12.0.0'
          corepack pnpm install --frozen-lockfile --ignore-scripts
          git diff --exit-code -- package.json pnpm-lock.yaml pnpm-workspace.yaml
      - name: Original Node typecheck
        working-directory: source
        run: corepack pnpm run typecheck:node
      - name: Original Web typecheck
        if: \${{ !cancelled() && steps.dependencies.conclusion == 'success' }}
        working-directory: source
        run: corepack pnpm run typecheck:web
`
}

export function validateChecksConfiguration(config) {
  if (
    config?.repository !== CHECKS_REPO ||
    !Number.isSafeInteger(config.repositoryId) ||
    config.repositoryId < 1 ||
    !Number.isSafeInteger(config.workflowId) ||
    config.workflowId < 1 ||
    !SHA.test(config.workflowSha) ||
    Object.keys(config).sort().join(',') !== 'repository,repositoryId,workflowId,workflowSha'
  ) {
    throw new Error('Dedicated CI requires an exact reviewed repository and workflow configuration')
  }
  return config
}

export function verifyChecksReceipt(config, expected, run, jobs) {
  validateChecksConfiguration(config)
  const job = jobs?.jobs?.[0]
  if (
    run?.id !== expected.runId ||
    run.run_attempt !== 1 ||
    run.repository?.id !== config.repositoryId ||
    run.head_repository?.id !== config.repositoryId ||
    run.workflow_id !== config.workflowId ||
    run.event !== 'workflow_dispatch' ||
    run.path !== CHECKS_WORKFLOW_PATH ||
    run.head_sha !== config.workflowSha ||
    run.head_branch !== 'main' ||
    run.display_title !== `worker-${expected.requestId}` ||
    run.status !== 'completed' ||
    run.conclusion !== 'success' ||
    jobs.total_count !== 1 ||
    jobs.jobs.length !== 1 ||
    !Number.isSafeInteger(job?.id) ||
    job.id < 1 ||
    job.run_id !== run.id ||
    job.run_attempt !== 1 ||
    job.head_sha !== config.workflowSha ||
    job.head_branch !== 'main' ||
    job.name !== `typecheck (${expected.requestId})` ||
    job.runner_group_name !== 'GitHub Actions' ||
    JSON.stringify(job.labels) !== '["ubuntu-24.04"]' ||
    job.status !== 'completed' ||
    job.conclusion !== 'success'
  ) {
    throw new Error('Dedicated CI run or job differs from the requested immutable check')
  }
  for (const name of [
    'Validate request',
    'Checkout immutable snapshot',
    'Verify snapshot tree',
    'Node 24',
    'Frozen dependencies',
    'Original Node typecheck',
    'Original Web typecheck'
  ]) {
    const steps = job.steps?.filter((step) => step.name === name)
    if (
      steps?.length !== 1 ||
      steps[0].status !== 'completed' ||
      steps[0].conclusion !== 'success'
    ) {
      throw new Error(`Dedicated CI step did not pass: ${name}`)
    }
  }
  return {
    sourceSha: expected.sourceSha,
    sourceTree: expected.sourceTree,
    snapshotSha: expected.snapshotSha,
    workflowSha: config.workflowSha,
    runId: run.id,
    jobId: job.id,
    repository: config.repository
  }
}
