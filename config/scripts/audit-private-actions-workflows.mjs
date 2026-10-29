import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

const INTERACTIVE_ONLY = new Set(['workflow_dispatch', 'workflow_call'])
const PRIVILEGED_TRIGGERS = new Set([
  'pull_request_target',
  'workflow_run',
  'repository_dispatch',
  'issue_comment',
  'issues',
  'release',
  'deployment',
  'deployment_status'
])

function asObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

export function triggerNames(value) {
  if (typeof value === 'string') {
    return [value]
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value
  }
  const object = asObject(value)
  return object ? Object.keys(object) : []
}

function writePermissions(value) {
  if (value === 'write-all') {
    return ['write-all']
  }
  const object = asObject(value)
  return object
    ? Object.entries(object)
        .filter(([, access]) => access === 'write')
        .map(([scope]) => scope)
    : []
}

function selfHostedRunner(value) {
  if (typeof value === 'string') {
    return value.includes('self-hosted')
  }
  if (Array.isArray(value)) {
    return value.some(selfHostedRunner)
  }
  const object = asObject(value)
  return object ? selfHostedRunner(object.labels) : false
}

/**
 * Static evidence only: inspect source YAML, never access GitHub settings,
 * credential values, billing or runner APIs. A clean inventory is NOT
 * permission to enable repository Actions.
 */
export function inspectPrivateWorkflow(file, source) {
  const parsed = asObject(YAML.parse(source, { uniqueKeys: true }))
  if (!parsed) {
    throw new Error('Workflow is not a YAML mapping: ' + file)
  }
  const events = triggerNames(parsed.on).sort()
  if (events.length === 0) {
    throw new Error('Workflow trigger is missing or unsupported: ' + file)
  }
  const jobs = Object.values(asObject(parsed.jobs) ?? {}).filter((job) => asObject(job))
  const writeScopes = [
    ...new Set([
      ...writePermissions(parsed.permissions),
      ...jobs.flatMap((job) => writePermissions(job.permissions))
    ])
  ].sort()
  const flags = {
    automaticTrigger: events.some((event) => !INTERACTIVE_ONLY.has(event)),
    privilegedTrigger: events.some((event) => PRIVILEGED_TRIGGERS.has(event)),
    tokenWrite: writeScopes.length > 0,
    oidcWrite: writeScopes.includes('id-token') || writeScopes.includes('write-all'),
    secretReference: /\$\{\{\s*secrets\./.test(source),
    inheritedSecrets: jobs.some((job) => job.secrets === 'inherit'),
    environment: jobs.some((job) => job.environment !== undefined),
    selfHostedRunner: jobs.some((job) => selfHostedRunner(job['runs-on'])),
    unknownDefaultTokenPermissions:
      parsed.permissions === undefined &&
      (jobs.length === 0 || jobs.some((job) => job.permissions === undefined)),
    reusableWorkflow: events.includes('workflow_call')
  }
  return {
    file,
    events,
    writeScopes,
    flags,
    needsManualReview: Object.values(flags).some(Boolean)
  }
}

export function inventoryPrivateWorkflows(directory) {
  return readdirSync(directory)
    .filter((file) => /\.ya?ml$/.test(file))
    .sort()
    .map((file) => inspectPrivateWorkflow(file, readFileSync(join(directory, file), 'utf8')))
}

export function summarizePrivateWorkflows(workflows) {
  const eventCounts = {}
  const flagCounts = {}
  for (const workflow of workflows) {
    for (const event of workflow.events) {
      eventCounts[event] = (eventCounts[event] ?? 0) + 1
    }
    for (const [flag, value] of Object.entries(workflow.flags)) {
      if (value) {
        flagCounts[flag] = (flagCounts[flag] ?? 0) + 1
      }
    }
  }
  return {
    workflowFiles: workflows.length,
    needingManualReview: workflows.filter((workflow) => workflow.needsManualReview).length,
    eventCounts: Object.fromEntries(Object.entries(eventCounts).sort()),
    flagCounts: Object.fromEntries(Object.entries(flagCounts).sort())
  }
}

function runCli() {
  const args = process.argv.slice(2)
  if (args.some((arg) => arg !== '--json')) {
    throw new Error('Usage: node config/scripts/audit-private-actions-workflows.mjs [--json]')
  }
  const directory = resolve(process.cwd(), '.github', 'workflows')
  const workflows = inventoryPrivateWorkflows(directory)
  const output = { summary: summarizePrivateWorkflows(workflows), workflows }
  console.log(JSON.stringify(output, null, 2))
  console.error(
    '[private-actions-inventory] STATIC ONLY: not an Actions-enable gate; ' +
      'review actual workflow activation, secrets, runners, billing and permissions on GitHub.'
  )
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    runCli()
  } catch (error) {
    console.error('[private-actions-inventory] ' + String(error))
    process.exitCode = 1
  }
}
