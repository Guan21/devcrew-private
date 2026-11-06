import { readCompletedTask } from './devcrew-local-codex-journal.mjs'
import { classifyCodexFailure } from './devcrew-local-codex-failure.mjs'
import { reportOutcome } from './devcrew-local-codex-outcome.mjs'
import {
  extractTestDiagnostics,
  normalizeTestDiagnostics
} from './devcrew-local-codex-test-diagnostics.mjs'

export async function recoverModel(
  run,
  {
    beforeRetry,
    record,
    now = () => performance.now(),
    wait = (ms) => new Promise((done) => setTimeout(done, ms)),
    budgetMs = 70 * 60_000
  }
) {
  const started = now()
  for (let attempt = 1; attempt <= 3; attempt++) {
    const remaining = budgetMs - (now() - started)
    if (remaining <= 0) {
      throw new Error('Model recovery budget exhausted')
    }
    await record({ attempt, state: 'started' })
    try {
      const output = await run(remaining)
      await record({ attempt, state: 'completed' })
      return output
    } catch (error) {
      const p = error.localProcess
      await record({ attempt, state: 'failed', ...(p ? { process: p } : {}) })
      const delay = attempt === 1 ? 60_000 : 300_000
      if (
        attempt === 3 ||
        p?.retryBeforeTools !== true ||
        !['capacity', 'rate-limit', 'network'].includes(p.failureKind) ||
        budgetMs - (now() - started) <= delay
      ) {
        throw error
      }
      await wait(delay)
      await beforeRetry()
    }
  }
}

export function diagnoseCompletedTask(home, targetId, sha) {
  const report = readCompletedTask(home, targetId)
  if (reportOutcome(report) !== 'FAIL' || report.sha !== sha || !Array.isArray(report.steps)) {
    throw new Error('Diagnostic target is not the expected failed source task')
  }
  return {
    targetId,
    targetWorkerSha: /^[0-9a-f]{40}$/.test(report.workerSha) ? report.workerSha : null,
    steps: report.steps
      .filter((s) => s.passed === false)
      .map((s) => ({
        name: /^[a-z0-9-]{1,64}$/.test(s.name) ? s.name : 'unknown',
        passed: false,
        ...(s.name === 'vitest'
          ? {
              testDiagnostics: s.testDiagnostics
                ? normalizeTestDiagnostics(s.testDiagnostics)
                : extractTestDiagnostics(s.output ?? '')
            }
          : {}),
        process: {
          ...s.process,
          failureKind:
            s.name === 'codex' ? classifyCodexFailure(s.output ?? '', s.process ?? {}) : 'unknown'
        }
      }))
  }
}
