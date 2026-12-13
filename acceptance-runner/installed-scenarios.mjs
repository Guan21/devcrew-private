import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual as same } from 'node:util'

const blocked = (reason) => ({ status: 'BLOCKED', reason })
const missed = { status: 'NOT_RUN', reason: 'No active Main turn observed before revocation' }
const filled = (obj, keys) =>
  keys.every((key) => typeof obj?.[key] === 'string' && obj[key].length > 0)

export async function recordUiStage(entry, scenarios, scenario, work) {
  try {
    const outcome = await work()
    if (scenario) {
      scenarios[scenario] = outcome
    }
    entry.status = scenario ? outcome.status : 'PASS'
  } catch (error) {
    entry.status = /^Error: Native (AX|dialog)/.test(String(error)) ? 'BLOCKED' : 'FAIL'
    if (scenario) {
      scenarios[scenario] = { status: entry.status, reason: 'Stage error' }
    }
    entry.error = String(error?.stack ?? error)
    throw error
  }
}

export function cancellationState(records, before) {
  return operationState(records, before, false)
}

const timeoutReason = 'STRUCTURED_PROVIDER_RECOVERY_TIMEOUT'

export function outageOutcome(state, records = []) {
  const result =
    state === `FAILED — ${timeoutReason}`
      ? operationState(records, undefined, true)
      : blocked('Expected the provider recovery timeout in the UI')
  return { ...result, operationState: state }
}

// One fresh preparation in the isolated profile. UUID file order is unrelated to transition order.
function operationState(records, before, outage) {
  const rows = records
    .filter((row) => row.state !== undefined)
    .sort((a, b) => a.observedMonotonicAt - b.observedMonotonicAt)
  if (!rows.length) {
    return before || outage ? blocked('Missing admission records') : missed
  }
  const first = rows[0]
  const invalid = blocked('Missing, ambiguous or inconsistent admission records')
  if (
    first.state !== 'PREPARED' ||
    typeof first.operationHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(first.operationHash) ||
    !filled(first.scope, [
      'projectId',
      'workspaceId',
      'authorizationEpoch',
      'authorizationSessionId',
      'grantId'
    ]) ||
    !Number.isFinite(first.scope.expiresAt) ||
    rows.some(
      (row, index) =>
        row.version !== 3 ||
        row.transport !== 'app-server' ||
        row.operationHash !== first.operationHash ||
        !same(row.scope, first.scope) ||
        !Number.isFinite(row.observedMonotonicAt) ||
        row.observedMonotonicAt >= first.scope.expiresAt ||
        (index > 0 &&
          (row.state === 'PREPARED' ||
            row.observedMonotonicAt <= rows[index - 1].observedMonotonicAt))
    )
  ) {
    return invalid
  }
  const index = rows.findIndex((row) => row.state === 'OBSERVING')
  if (index === -1) {
    return before || outage ? invalid : missed
  }
  const active = rows[index]
  if (
    index < 2 ||
    !filled(active.identity, ['attemptId', 'agentInstanceId', 'requestId', 'runId', 'taskId']) ||
    !Number.isSafeInteger(active.identity.generation) ||
    !['projectId', 'workspaceId', 'authorizationEpoch', 'authorizationSessionId', 'grantId'].every(
      (key) => active.identity[key] === first.scope[key]
    ) ||
    !filled(active.providerTurn, ['providerSessionId', 'providerThreadId', 'providerTurnId']) ||
    !Number.isSafeInteger(active.child?.pid) ||
    active.child.pid <= 0 ||
    !Number.isFinite(active.child.creationTimeMs) ||
    !filled(active.child, ['imagePath']) ||
    active.cleanup !== 'not-started' ||
    rows
      .slice(1, index)
      .some(
        (row) =>
          row.state !== 'SUBMITTING' ||
          !same(row.identity, active.identity) ||
          (row.child !== undefined && !same(row.child, active.child))
      ) ||
    (before && !same(active, before))
  ) {
    return invalid
  }
  const later = rows.slice(index + 1)
  if (!before && !outage) {
    return later.length ? missed : active
  }
  if (!outage && later.some((row) => row.state === 'PROVEN')) {
    return missed
  }
  if (
    later.some(
      (row) =>
        row.state !== (outage ? 'FAILED' : 'REVOKED') ||
        row.reason !== (outage ? timeoutReason : 'REVOKED') ||
        row.observedMonotonicAt <= active.observedMonotonicAt ||
        !same(row.identity, active.identity) ||
        !same(row.child, active.child) ||
        !same(row.providerTurn, active.providerTurn) ||
        !['pending', 'exited'].includes(row.cleanup)
    )
  ) {
    return invalid
  }
  if (later.at(-1)?.cleanup !== 'exited') {
    return blocked('Owned child exit unverified')
  }
  return {
    status: 'PASS',
    operationHash: first.operationHash,
    ownedChildExited: true,
    evidence: outage
      ? 'Provider recovery timeout and matching owned child exited'
      : 'Main OBSERVING before UI revoke, matching REVOKED and owned child exited',
    descendantExitClaimed: false
  }
}

export async function watchAdmission(directory) {
  const old = new Set(await readdir(directory))
  async function poll(classify, timeoutMs) {
    const deadline = performance.now() + timeoutMs
    let result
    do {
      const rows = []
      try {
        for (const file of await readdir(directory, { withFileTypes: true })) {
          if (!file.name.endsWith('.json') || old.has(file.name)) {
            continue
          }
          if (!file.isFile()) {
            return blocked('Unexpected admission file')
          }
          rows.push(JSON.parse(await readFile(join(directory, file.name), 'utf8')))
        }
        result = classify(rows)
        if (
          result.state === 'OBSERVING' ||
          result.status === 'PASS' ||
          rows.some((row) => ['PROVEN', 'EXPIRED', 'QUARANTINED'].includes(row.state))
        ) {
          return result
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error
        }
        result = blocked('Incomplete admission file')
      }
      await delay(100)
    } while (performance.now() < deadline)
    return result
  }
  return {
    beforeRevoke: () => poll(cancellationState, 15000),
    afterRevoke: (before) =>
      before.state === 'OBSERVING' ? poll((rows) => cancellationState(rows, before), 5000) : before,
    afterOutage: (state) => poll((rows) => outageOutcome(state, rows), 5000)
  }
}

export function uiSucceeded(status) {
  return status === 'PASS' || status === 'PASS_WITH_GAPS'
}

export function uiOutcome(scenarios, { exerciseRunningCancellation, stopProvider } = {}) {
  const statuses = Object.values(scenarios).map((s) => s.status)
  if (statuses.includes('FAIL')) {
    return 'FAIL'
  }
  if (
    (exerciseRunningCancellation && scenarios.runningCancellation?.status !== 'PASS') ||
    (stopProvider && scenarios.providerFailureCleanup?.status !== 'PASS') ||
    statuses.some((s) => s !== 'PASS' && s !== 'NOT_RUN')
  ) {
    return 'BLOCKED'
  }
  return statuses.includes('NOT_RUN') ? 'PASS_WITH_GAPS' : 'PASS'
}
