import { createHash } from 'node:crypto'
export const manifest = {
  version: 1,
  name: 'Windows offline workflow',
  goal: 'Verify checkpointed local dispatch.',
  tasks: [
    { id: 'make', role: 'implement', agent: 'codex', spec: 'HARNESS_CI_MAKE', dependsOn: [] },
    { id: 'verify', role: 'review', agent: 'codex', spec: 'HARNESS_CI_VERIFY', dependsOn: ['make'] }
  ],
  limits: {
    maxStarts: 2,
    maxMinutes: 5,
    estimate: { maxUsdCents: 45, usdCentsPerStart: { codex: 30 } }
  }
}
export const content = JSON.stringify(manifest)
export const digest = createHash('sha256').update(content).digest('hex')
export function publicCode(value) {
  if (typeof value !== 'string' || value.length > 48) {
    return null
  }
  return /^(?:DIALOG_(?:TIMEOUT|BODY|SCOPE|ACTION)|WORKSPACE_(?:GUARD|FIXTURE|GIT|SETTINGS|REPO|CREATE|IDENTITY|AGENT|TIMEOUT|RECEIPT)|(?:FAIL_)?(?:CLAIMED|SESSION|CREATE|PLAN|CONNECT|COMPLETE|READY|ACK|WAIT_RELEASE|SEND_MAKE|MAKE_DONE|SEND_VERIFY|VERIFY_DONE))$/.test(
    value
  )
    ? value
    : null
}
export function projectOutcome(row) {
  return (
    row?.status === 'workers_succeeded' &&
    row.totalStarts === 2 &&
    row.totalEstimatedUsdCents === 60 &&
    row.acceptance === 'not_evaluated' &&
    row.taskCount === 2
  )
}
