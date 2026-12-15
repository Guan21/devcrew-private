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
export function runtimeFault(data) {
  const gap = data?.gap
  const runtimeCode = data?.runtimeCode
  return {
    ...(typeof gap === 'string' &&
    /^(identity|terminal|outcome|missing_status|stale_status|liveness|attention|control|binding|task_list|worker_start|worker_read|dispatch_history|inbox|checkpoint)$/.test(
      gap
    )
      ? { gap }
      : {}),
    ...(typeof runtimeCode === 'string' &&
    /^(consumer_fenced|operation_unknown|request_mismatch|invalid_argument|internal_error|runtime_timeout|runtime_unavailable|runtime_busy|runtime_error|contract_mismatch|task_not_found|task_not_ready|task_not_startable|worker_not_found|worker_start_failed|worktree_not_found|dispatch_not_found|permission_denied|unauthorized|method_not_found|harness_control_unavailable|terminal_not_found|agent_not_found|agent_unavailable|nested_worker_depth_exceeded|worker_limit_reached|terminal_unavailable|run_not_found|type_error|syntax_error|other_rpc|unexpected)$/.test(
      runtimeCode
    )
      ? { runtimeCode }
      : {})
  }
}
export const digest = createHash('sha256').update(content).digest('hex')
export function publicCode(value) {
  if (value === 'REPORT' || value === 'FAIL_REPORT') {
    return value
  }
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
